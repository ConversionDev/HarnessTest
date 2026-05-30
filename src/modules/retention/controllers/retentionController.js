/**
 * src/modules/retention/controllers/retentionController.js
 *
 * 이직예측/리텐션 모듈 컨트롤러.
 *
 * 책임:
 *   - HTTP 요청/응답 처리
 *   - 서비스 계층(featureCollector, riskAssessor) 오케스트레이션
 *   - 공통 컴포넌트(recommendationStore, notificationService, auditLogger) 연동
 *   - 접근 권한 검증 (라우터 미들웨어 + 추가적 sanity check)
 *
 * 핵심 흐름:
 *   listHighRisk        : risk_records JOIN ai_recommendations 의 최근 HIGH 행 목록
 *   getEmployeeRisk     : 단일 직원 위험도 상세 (최근 1건 + 히스토리)
 *   getDepartmentReport : 부서별 집계 (개별 식별자 제외)
 *   approveRetentionAction : ai_recommendations 상태 갱신 + approval_history 기록
 *                            + 워크플로우 모듈에 액션 실행 요청
 *
 * 본 컨트롤러는 직접 Claude API 를 호출하지 않는다.
 * 위험도 평가는 services/riskAssessor.js 와 jobs/dailyRiskJob.js 가 담당한다.
 */

'use strict';

const featureCollector = require('../services/featureCollector');
const riskAssessor = require('../services/riskAssessor');
const RiskRecord = require('../models/RiskRecord');

// 외부 공통 패키지 (monorepo shared)
const recommendationStore = require('../../../shared/recommendationStore');
const notificationService = require('../../../shared/notificationService');
const auditLogger = require('../../../shared/auditLogger');
const workflowService = require('../../../shared/workflowService');
const db = require('../../../shared/db');

const MODULE_TYPE = 'RETENTION';

// 입사 N개월 미만은 위험도 예측에서 제외 (데이터 부족)
const MIN_TENURE_MONTHS = 3;

/**
 * GET /api/v1/retention/high-risk
 */
async function listHighRisk(req, res, next) {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const pageSize = Math.min(parseInt(req.query.pageSize, 10) || 20, 100);
    const filters = {
      departmentId: req.query.departmentId ? parseInt(req.query.departmentId, 10) : null,
      minScore: req.query.minScore ? parseFloat(req.query.minScore) : null
    };

    const result = await RiskRecord.listHighRisk({ page, pageSize, filters });

    return res.status(200).json({
      items: result.items,
      page,
      pageSize,
      total: result.total
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/retention/:employeeId
 */
async function getEmployeeRisk(req, res, next) {
  try {
    const employeeId = parseInt(req.params.employeeId, 10);
    if (!Number.isInteger(employeeId) || employeeId <= 0) {
      return res.status(400).json({ error: 'INVALID_REQUEST', message: 'employeeId is invalid' });
    }

    const employee = await db('employees')
      .leftJoin('departments as d', 'd.id', 'employees.department_id')
      .leftJoin('job_grades as g', 'g.id', 'employees.job_grade_id')
      .where('employees.id', employeeId)
      .select(
        'employees.id',
        'employees.name',
        'employees.hire_date',
        'employees.status',
        'd.id as department_id',
        'd.name as department_name',
        'g.id as job_grade_id',
        'g.code as job_grade_code',
        'g.name as job_grade_name'
      )
      .first();

    if (!employee) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Employee not found' });
    }

    const tenureMonths = monthsBetween(employee.hire_date, new Date());

    if (tenureMonths < MIN_TENURE_MONTHS) {
      return res.status(422).json({
        error: 'INSUFFICIENT_DATA',
        message: `입사 ${MIN_TENURE_MONTHS}개월 미만 직원은 이직 위험 예측 대상에서 제외됩니다.`,
        tenure_months: tenureMonths
      });
    }

    const [latest, history, pendingApproval] = await Promise.all([
      RiskRecord.findLatestByEmployee(employeeId),
      RiskRecord.findHistoryByEmployee(employeeId, 12),
      recommendationStore.findPendingByTarget({
        moduleType: MODULE_TYPE,
        targetId: employeeId
      })
    ]);

    return res.status(200).json({
      employee: {
        id: employee.id,
        name: employee.name,
        department: { id: employee.department_id, name: employee.department_name },
        job_grade: { id: employee.job_grade_id, code: employee.job_grade_code, name: employee.job_grade_name },
        hire_date: employee.hire_date,
        tenure_months: tenureMonths
      },
      latest_record: latest
        ? {
            id: latest.id,
            evaluated_at: latest.evaluated_at,
            risk_level: latest.risk_level,
            risk_score: Number(latest.risk_score),
            behavior_signals: latest.behavior_signals,
            primary_risk_factors: latest.recommended_actions?.primary_risk_factors || [],
            recommendation: latest.recommendation_json || null,
            recommendation_status: latest.recommendation_status || null,
            confidence: latest.confidence_score != null ? Number(latest.confidence_score) : null
          }
        : null,
      history: history.map((h) => ({
        evaluated_at: h.evaluated_at,
        risk_level: h.risk_level,
        risk_score: Number(h.risk_score)
      })),
      pending_approval: pendingApproval || null
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/retention/department-report
 *
 * 부서별 위험 현황 집계 — 개별 직원 식별자는 응답에 포함되지 않는다.
 * 표본 부족 부서(< 5명)는 'INSUFFICIENT_SAMPLE' 로 표시되어 정확한 비율을 노출하지 않는다 (재식별 위험 완화).
 */
async function getDepartmentReport(req, res, next) {
  try {
    const periodDays = Math.min(parseInt(req.query.periodDays, 10) || 30, 365);
    const stats = await RiskRecord.computeDepartmentReport({ periodDays });

    return res.status(200).json({
      generatedAt: new Date().toISOString(),
      window: { periodDays },
      ...stats
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/retention/:id/approve
 *
 * 리텐션 액션 승인/수정/거부.
 *
 * 공통 워크플로우 규약(01_architecture.md §4) 을 따른다:
 *   1) ai_recommendations.status 갱신
 *   2) approval_history 행 추가 (감사 추적)
 *   3) APPROVED / MODIFIED 시 워크플로우 모듈에 액션 실행 요청
 *   4) HR 담당자에게 처리 결과 알림
 */
async function approveRetentionAction(req, res, next) {
  try {
    const recommendationId = parseInt(req.params.id, 10);
    if (!Number.isInteger(recommendationId) || recommendationId <= 0) {
      return res.status(400).json({ error: 'INVALID_REQUEST', message: 'id is invalid' });
    }

    const { decision, modified_content, reason } = req.body || {};
    const validDecisions = ['APPROVED', 'MODIFIED', 'REJECTED'];
    if (!validDecisions.includes(decision)) {
      return res.status(400).json({
        error: 'INVALID_REQUEST',
        message: `decision must be one of ${validDecisions.join(',')}`
      });
    }
    if (decision === 'MODIFIED' && !modified_content) {
      return res.status(400).json({
        error: 'INVALID_REQUEST',
        message: 'modified_content is required when decision=MODIFIED'
      });
    }
    if ((decision === 'REJECTED' || decision === 'MODIFIED') && !reason) {
      return res.status(400).json({
        error: 'INVALID_REQUEST',
        message: 'reason is required when decision is REJECTED or MODIFIED'
      });
    }

    // 추천 조회 (RETENTION 인지 확인)
    const rec = await recommendationStore.findById(recommendationId);
    if (!rec) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Recommendation not found' });
    }
    if (rec.module_type !== MODULE_TYPE) {
      return res.status(400).json({
        error: 'WRONG_MODULE',
        message: `Recommendation belongs to ${rec.module_type}, not RETENTION`
      });
    }
    if (rec.status !== 'PENDING') {
      return res.status(409).json({
        error: 'ALREADY_REVIEWED',
        message: `Recommendation status is already '${rec.status}'`
      });
    }

    const actorId = req.user?.employee_id;
    if (!actorId) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'actor identity required' });
    }

    // 추천 상태 갱신
    const updated = await recommendationStore.updateStatus(recommendationId, {
      status: decision,
      reviewed_by: actorId,
      reviewed_at: new Date(),
      review_note: reason || null
    });

    // 감사 추적
    await auditLogger.record({
      recommendation_id: recommendationId,
      action: decision,
      original_content: rec.recommendation_json,
      modified_content: decision === 'MODIFIED' ? modified_content : null,
      reason: reason || null,
      actor_id: actorId
    });

    // 워크플로우 등록 (APPROVED / MODIFIED)
    let scheduledActions = [];
    if (decision === 'APPROVED' || decision === 'MODIFIED') {
      const actions =
        decision === 'MODIFIED'
          ? modified_content?.recommended_actions || []
          : rec.recommendation_json?.recommendation?.recommended_actions || [];

      // 워크플로우 모듈의 우선순위 매핑: 즉시 → P0, 1주 → P1, 1개월 → P2
      scheduledActions = await Promise.all(
        actions.map((action) =>
          workflowService.scheduleRetentionAction({
            recommendationId,
            employeeId: rec.target_id,
            actionType: action.type || action.action,
            urgency: action.urgency,
            priority: mapUrgencyToPriority(action.urgency),
            note: action.note || action.expected_effect || null,
            ownerId: actorId
          })
        )
      );

      // risk_records 의 taken_actions 갱신
      await RiskRecord.appendTakenActions(rec.target_id, scheduledActions);
    }

    // HR 담당자에게 처리 알림
    await notificationService.notify({
      recipientId: actorId,
      urgency: 'DAILY',
      moduleType: MODULE_TYPE,
      title: '리텐션 액션 처리 완료',
      body: `추천 #${recommendationId} 가 ${decision} 처리되었습니다.`,
      recommendationId
    });

    return res.status(200).json({
      recommendationId,
      status: updated.status,
      reviewedAt: updated.reviewed_at,
      scheduledActions
    });
  } catch (err) {
    return next(err);
  }
}

// ───────────────────── helpers ─────────────────────

function monthsBetween(from, to) {
  if (!from) return 0;
  const a = new Date(from);
  const b = new Date(to);
  return (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
}

function mapUrgencyToPriority(urgency) {
  switch (urgency) {
    case '즉시':
    case 'IMMEDIATE':
      return 'P0';
    case '1주':
    case 'WEEK':
      return 'P1';
    case '1개월':
    case 'MONTH':
      return 'P2';
    default:
      return 'P2';
  }
}

module.exports = {
  listHighRisk,
  getEmployeeRisk,
  getDepartmentReport,
  approveRetentionAction
};
