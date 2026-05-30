/**
 * src/modules/retention/jobs/dailyRiskJob.js
 *
 * 매일 오전 7시 실행되는 배치 — 전 직원 이직 위험도 자동 계산.
 *
 * 순서:
 *   1. ACTIVE 직원 목록 조회
 *   2. 입사 3개월 미만 직원은 건너뜀 (featureCollector 가 eligible=false 반환)
 *   3. 각 직원에 대해:
 *      a. featureCollector.collectFeatures()
 *      b. riskAssessor.assessRisk()           → Claude API
 *      c. risk_records 행 저장 + ai_recommendations PENDING 행 저장
 *      d. risk_level=HIGH 면 HR 담당자에게 즉시 알림 (urgency=IMMEDIATE)
 *   4. 전체 실행 로그 (성공/실패/건너뜀 카운트) 를 batch_logs 에 기록
 *
 * 운영 정책:
 *   - cron 표현식: '0 7 * * *' (매일 07:00 KST)
 *   - 동시 처리 한도: API rate-limit(이직 10/min) 을 넘지 않도록 concurrency=4 로 throttle
 *   - 실패 시: 개별 직원 실패는 로깅만 하고 배치는 계속 진행
 *   - 중복 실행 방지: batch_locks 테이블의 advisory lock 으로 보호
 */

'use strict';

const featureCollector = require('../services/featureCollector');
const riskAssessor = require('../services/riskAssessor');
const RiskRecord = require('../models/RiskRecord');

const db = require('../../../shared/db');
const recommendationStore = require('../../../shared/recommendationStore');
const notificationService = require('../../../shared/notificationService');
const batchLock = require('../../../shared/batchLock');

const MODULE_TYPE = 'RETENTION';
const JOB_NAME = 'retention.dailyRiskJob';
const CONCURRENCY = 4;

/**
 * 배치 메인 엔트리.
 *
 * @returns {Promise<{ processed, skipped, failed, highRisk, durationMs }>}
 */
async function runDailyRiskAssessment(options = {}) {
  const dryRun = options.dryRun === true;
  const startedAt = Date.now();
  const lock = await batchLock.acquire(JOB_NAME);
  if (!lock.ok) {
    return { skipped_run: true, reason: 'ALREADY_RUNNING' };
  }

  const counters = {
    processed: 0,
    skipped: 0,
    failed: 0,
    highRisk: 0
  };

  try {
    const employees = await getActiveEmployees();

    // concurrency 제한 워커 풀
    const queue = [...employees];
    const workers = Array.from({ length: CONCURRENCY }, () =>
      (async () => {
        while (queue.length) {
          const emp = queue.shift();
          if (!emp) break;
          try {
            const result = await processEmployee(emp, { dryRun });
            if (result.status === 'skipped') counters.skipped += 1;
            else if (result.status === 'processed') {
              counters.processed += 1;
              if (result.risk_level === 'HIGH') counters.highRisk += 1;
            }
          } catch (err) {
            counters.failed += 1;
            // 개별 실패는 로깅만 — 배치는 계속
            await logJobError(emp.id, err);
          }
        }
      })()
    );

    await Promise.all(workers);

    const durationMs = Date.now() - startedAt;
    await db('batch_logs')
      .insert({
        job_name: JOB_NAME,
        started_at: new Date(startedAt),
        finished_at: new Date(),
        duration_ms: durationMs,
        result_json: JSON.stringify(counters),
        success: true
      })
      .catch(() => {});

    return { ...counters, durationMs };
  } finally {
    await batchLock.release(JOB_NAME, lock.token);
  }
}

/**
 * 단일 직원 처리.
 */
async function processEmployee(employee, { dryRun }) {
  const bundle = await featureCollector.collectFeatures(employee.id);
  if (!bundle.eligible) {
    return { status: 'skipped', reason: bundle.reason };
  }

  const aiResult = await riskAssessor.assessRisk(bundle);
  const aiResponse = aiResult.parsed;
  const recommendation = aiResponse.recommendation;

  if (dryRun) {
    return {
      status: 'processed',
      risk_level: recommendation.risk_level,
      dryRun: true
    };
  }

  // risk_records 저장 (score 0~100 → 0~1 변환 후 NUMERIC(4,3) 컬럼에 적합)
  const record = await RiskRecord.create({
    employee_id: employee.id,
    evaluated_at: new Date(),
    behavior_signals: bundle.features,
    risk_score: Number((recommendation.risk_score / 100).toFixed(3)),
    risk_level: recommendation.risk_level,
    recommended_actions: {
      primary_risk_factors: recommendation.primary_risk_factors || [],
      actions: recommendation.recommended_actions || []
    }
  });

  // ai_recommendations PENDING 저장 (단일 통합 추천 테이블)
  const rec = await recommendationStore.create({
    module_type: MODULE_TYPE,
    target_id: employee.id, // RETENTION 의 target_id 는 employees.id (01_data_schema.md 명시)
    recommendation_json: aiResponse,
    confidence_score: aiResponse.confidence,
    metadata: { ...aiResult.metadata, risk_record_id: record.id },
    status: 'PENDING'
  });

  // HIGH 위험 → 즉시 알림 (HR 담당자 전체 또는 부서 담당자)
  if (recommendation.risk_level === 'HIGH') {
    await notifyHrManagersOfHighRisk({
      employee,
      recommendation,
      recommendationId: rec.id,
      riskRecordId: record.id,
      confidence: aiResponse.confidence
    });
  }

  return {
    status: 'processed',
    risk_level: recommendation.risk_level,
    recommendation_id: rec.id,
    risk_record_id: record.id
  };
}

// ───────────────────── 헬퍼 ─────────────────────

async function getActiveEmployees() {
  return db('employees').where({ status: 'ACTIVE' }).select('id', 'department_id', 'hire_date');
}

async function notifyHrManagersOfHighRisk({
  employee,
  recommendation,
  recommendationId,
  riskRecordId,
  confidence
}) {
  // HR 담당자 풀: HR_MANAGER + 해당 부서 담당 HR_BP
  const hrManagers = await db('employee_roles')
    .where(function () {
      this.where('role', 'HR_MANAGER').orWhere(function () {
        this.where('role', 'HR_BP').where('scope_department_id', employee.department_id);
      });
    })
    .pluck('employee_id');

  await Promise.all(
    hrManagers.map((recipientId) =>
      notificationService.notify({
        recipientId,
        urgency: 'IMMEDIATE',
        moduleType: MODULE_TYPE,
        title: 'HIGH 위험 직원 발견',
        body: `직원 #${employee.id} 의 이직 위험도가 HIGH 로 산정되었습니다. 즉시 검토가 필요합니다.`,
        actionUrl: `/retention/alerts/${recommendationId}`,
        recommendationId,
        meta: {
          risk_record_id: riskRecordId,
          risk_score: recommendation.risk_score,
          confidence
        }
      })
    )
  );
}

async function logJobError(employeeId, err) {
  await db('batch_errors')
    .insert({
      job_name: JOB_NAME,
      target_id: employeeId,
      error_message: err?.message || String(err),
      occurred_at: new Date()
    })
    .catch(() => {});
}

// ───────────────────── 스케줄러 등록 ─────────────────────
//
// 스케줄러 등록은 서비스 부트스트랩(예: src/bootstrap/scheduler.js) 에서 다음과 같이 호출:
//
//   const cron = require('node-cron');
//   const { runDailyRiskAssessment } = require('./modules/retention/jobs/dailyRiskJob');
//   cron.schedule('0 7 * * *', () => runDailyRiskAssessment(), { timezone: 'Asia/Seoul' });
//
// 본 모듈은 스케줄러 라이브러리에 직접 의존하지 않는다 (테스트 용이성).

module.exports = {
  runDailyRiskAssessment,
  processEmployee,
  JOB_NAME,
  CONCURRENCY
};
