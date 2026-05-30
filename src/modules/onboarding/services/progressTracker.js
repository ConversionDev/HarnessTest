/**
 * progressTracker.js
 *
 * 온보딩 진도 추적 및 지연 알림.
 *
 * 책임:
 *   - 한 직원의 온보딩 계획 진도 현황 조회 (계획 본문 + 예상/실제 비교)
 *   - 진도 갱신 (모듈/주차 완료 보고 처리)
 *   - 지연 판정 → HR + 멘토 알림 디스패치
 *   - 100% 도달 시 ONBOARDING_COMPLETED 이벤트 발행 (이직예측 모듈 등 소비자에게)
 *
 * 알림 기준 (01_ai_strategy.md 와 SKILL.md 의 가이드라인):
 *   - delayedBy >= 20% : WARNING (멘토에게 1차 알림)
 *   - delayedBy >= 30% : ALERT   (멘토 + HR 매니저 모두 알림)
 *   - delayedBy >= 50% : CRITICAL (HR + 멘토 + 직속 매니저)
 *
 * 외부 의존성은 주입 가능 (notifier, eventBus). 테스트 용이성 확보.
 */

'use strict';

const OnboardingPlan = require('../models/OnboardingPlan');

const DELAY_THRESHOLDS = Object.freeze({
  WARNING:  20,   // %
  ALERT:    30,
  CRITICAL: 50
});

/** 알림 미설정 시 사용하는 no-op notifier. */
const noopNotifier = {
  async notifyMentor()   {},
  async notifyHRManager() {},
  async notifyDirectManager() {}
};

/** 이벤트 버스 미설정 시 사용하는 no-op publisher. */
const noopEventBus = {
  async publish() {}
};

/**
 * 진도 현황 + 지연 판정 결과를 함께 반환.
 *
 * @param {object} db
 * @param {number} planId
 * @returns {Promise<{
 *   plan: object,
 *   delay: { expected: number, actual: number, delayedBy: number, isDelayed: boolean },
 *   severity: 'OK'|'WARNING'|'ALERT'|'CRITICAL'
 * }|null>}
 */
async function getProgress(db, planId) {
  const plan = await OnboardingPlan.findById(db, planId);
  if (!plan) return null;

  const delay = plan.computeDelay({ thresholdRatio: DELAY_THRESHOLDS.WARNING / 100 });
  const severity = classifySeverity(delay.delayedBy);

  return { plan: plan.toJSON(), delay, severity };
}

/** 한 직원의 활성 계획 진도 조회. */
async function getProgressByEmployee(db, employeeId) {
  const plan = await OnboardingPlan.findActiveByEmployee(db, employeeId);
  if (!plan) return null;
  const delay = plan.computeDelay({ thresholdRatio: DELAY_THRESHOLDS.WARNING / 100 });
  const severity = classifySeverity(delay.delayedBy);
  return { plan: plan.toJSON(), delay, severity };
}

function classifySeverity(delayedBy) {
  if (delayedBy >= DELAY_THRESHOLDS.CRITICAL) return 'CRITICAL';
  if (delayedBy >= DELAY_THRESHOLDS.ALERT)    return 'ALERT';
  if (delayedBy >= DELAY_THRESHOLDS.WARNING)  return 'WARNING';
  return 'OK';
}

/**
 * 진도를 갱신하고, 지연 시 알림을 보내며, 완료 시 이벤트를 발행한다.
 *
 * @param {object}   db
 * @param {number}   planId
 * @param {number}   newProgressPercent  0~100
 * @param {object}   [deps]
 * @param {object}   [deps.notifier]    notifyMentor/notifyHRManager/notifyDirectManager
 * @param {object}   [deps.eventBus]    publish(eventName, payload)
 * @returns {Promise<{ plan: object, delay: object, severity: string, notifications: string[], events: string[] }>}
 */
async function updateProgress(db, planId, newProgressPercent, deps = {}) {
  const notifier = deps.notifier ?? noopNotifier;
  const eventBus = deps.eventBus ?? noopEventBus;

  const updated = await OnboardingPlan.updateProgress(db, planId, newProgressPercent);
  if (!updated) {
    throw new Error(`OnboardingPlan ${planId} not found`);
  }

  const delay    = updated.computeDelay({ thresholdRatio: DELAY_THRESHOLDS.WARNING / 100 });
  const severity = classifySeverity(delay.delayedBy);

  const notifications = [];
  const events        = [];

  // 지연 단계별 알림
  if (severity === 'WARNING') {
    await notifier.notifyMentor(updated.employeeId, { planId, delay, severity });
    notifications.push('mentor');
  } else if (severity === 'ALERT') {
    await notifier.notifyMentor(updated.employeeId, { planId, delay, severity });
    await notifier.notifyHRManager(updated.employeeId, { planId, delay, severity });
    notifications.push('mentor', 'hr_manager');
  } else if (severity === 'CRITICAL') {
    await notifier.notifyMentor(updated.employeeId, { planId, delay, severity });
    await notifier.notifyHRManager(updated.employeeId, { planId, delay, severity });
    await notifier.notifyDirectManager(updated.employeeId, { planId, delay, severity });
    notifications.push('mentor', 'hr_manager', 'direct_manager');
  }

  // 완료 시 이벤트 발행
  if (Number(updated.progressPercent) >= 100 && updated.status === 'COMPLETED') {
    const payload = {
      event:         'ONBOARDING_COMPLETED',
      employee_id:   updated.employeeId,
      plan_id:       updated.id,
      completed_at:  new Date().toISOString(),
      total_weeks:   updated.curriculum?.length ?? null,
      qa_interaction_count: updated.qaInteractionCount
    };
    await eventBus.publish('ONBOARDING_COMPLETED', payload);
    events.push('ONBOARDING_COMPLETED');
  }

  return {
    plan: updated.toJSON(),
    delay,
    severity,
    notifications,
    events
  };
}

/**
 * 배치 작업용: 모든 활성 계획을 훑어 지연된 건에 알림을 보낸다.
 * 보통 매주 1회 스케줄러에서 호출.
 *
 * @param {object} db
 * @param {object} [deps]
 * @returns {Promise<{ checked: number, notified: number, details: object[] }>}
 */
async function sweepDelayedPlans(db, deps = {}) {
  const notifier = deps.notifier ?? noopNotifier;

  const { rows } = await db.query(
    `SELECT * FROM onboarding_plans WHERE status = 'ACTIVE'`
  );

  const details = [];
  let notified = 0;

  for (const row of rows) {
    const plan = new OnboardingPlan(row);
    const delay = plan.computeDelay({ thresholdRatio: DELAY_THRESHOLDS.WARNING / 100 });
    const severity = classifySeverity(delay.delayedBy);

    if (severity === 'OK') {
      details.push({ plan_id: plan.id, employee_id: plan.employeeId, severity, notified: false });
      continue;
    }

    await notifier.notifyMentor(plan.employeeId, { planId: plan.id, delay, severity });
    if (severity === 'ALERT' || severity === 'CRITICAL') {
      await notifier.notifyHRManager(plan.employeeId, { planId: plan.id, delay, severity });
    }
    if (severity === 'CRITICAL') {
      await notifier.notifyDirectManager(plan.employeeId, { planId: plan.id, delay, severity });
    }
    notified += 1;
    details.push({ plan_id: plan.id, employee_id: plan.employeeId, severity, notified: true, delay });
  }

  return { checked: rows.length, notified, details };
}

module.exports = {
  getProgress,
  getProgressByEmployee,
  updateProgress,
  sweepDelayedPlans,
  classifySeverity,
  DELAY_THRESHOLDS
};
