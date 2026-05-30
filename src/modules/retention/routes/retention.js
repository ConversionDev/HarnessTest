/**
 * src/modules/retention/routes/retention.js
 *
 * Express 라우터 — 이직예측/리텐션 AI 모듈 엔드포인트 정의.
 *
 * 모든 라우트는 API Gateway 의 JWT 인증·인가 미들웨어를 거친 후 호출된다.
 * 이직 위험 데이터의 민감도가 높기 때문에 본 라우터의 모든 엔드포인트는
 * HR 담당자 전용(`role=HR_MANAGER` 또는 `role=HR_ADMIN`) 으로 제한된다.
 * 직속 상관(line manager) 이라도 본인 부하 직원의 위험도 정보를 직접 열람할 수 없다.
 *
 * 라우트 핸들러는 controllers/retentionController.js 에 위임한다.
 *
 * 참고 문서:
 *   - _workspace/01_architecture.md
 *   - _workspace/01_data_schema.md  (risk_records, ai_recommendations)
 *   - _workspace/01_ai_strategy.md
 *   - _workspace/02_retention_spec.md
 */

'use strict';

const express = require('express');
const retentionController = require('../controllers/retentionController');

const router = express.Router();

/**
 * HR 담당자 전용 접근 제어 미들웨어.
 *
 * 이직 위험 정보는 HR 담당자(`HR_MANAGER`, `HR_ADMIN`) 만 열람할 수 있다.
 * 일반 매니저(`MANAGER`), 일반 직원(`EMPLOYEE`) 이 접근하면 403 으로 차단된다.
 * 낙인(stigma) 방지를 위한 핵심 안전장치.
 */
function requireHrRole(req, res, next) {
  const role = req.user?.role;
  const allowed = ['HR_MANAGER', 'HR_ADMIN'];
  if (!role || !allowed.includes(role)) {
    return res.status(403).json({
      error: 'FORBIDDEN',
      message: '이직 위험 정보는 HR 담당자만 열람할 수 있습니다.'
    });
  }
  return next();
}

// 모든 리텐션 라우트에 HR 전용 가드 적용
router.use(requireHrRole);

/**
 * GET /api/v1/retention/high-risk
 *
 * HIGH 위험 직원 목록 — HR 담당자 전용 대시보드용.
 *
 * Query:
 *   page=1
 *   pageSize=20
 *   departmentId? (선택 필터)
 *   minScore?     (선택 필터, 0~100)
 *
 * Response 200:
 *   {
 *     items: [{
 *       riskRecordId, recommendationId,
 *       employee: { id, name, department, job_grade, tenure_months },
 *       risk_level, risk_score,
 *       primary_risk_factors: ["..."],
 *       recommended_actions: [{ action, urgency, expected_effect }],
 *       evaluatedAt, status
 *     }],
 *     page, pageSize, total
 *   }
 */
router.get('/high-risk', retentionController.listHighRisk);

/**
 * GET /api/v1/retention/department-report
 *
 * 부서별 위험 현황 대시보드.
 *
 * Query:
 *   periodDays=30  (선택, 기본 30일)
 *
 * Response 200:
 *   {
 *     generatedAt,
 *     overall: {
 *       total_employees, eligible_count,
 *       distribution: { HIGH, MEDIUM, LOW },
 *       avg_score, high_risk_rate
 *     },
 *     by_department: [{
 *       department_id, department_name,
 *       total, HIGH, MEDIUM, LOW,
 *       avg_score, high_risk_rate
 *     }]
 *   }
 *
 * 주의: 본 응답에는 개별 직원 식별 정보를 포함하지 않는다 (집계 통계만).
 *       개인 식별 정보가 필요하면 /high-risk 또는 /:employeeId 를 사용한다.
 */
router.get('/department-report', retentionController.getDepartmentReport);

/**
 * GET /api/v1/retention/:employeeId
 *
 * 개인 위험도 상세 — 가장 최근 위험도 평가 + 위험 요인 + 추천 액션 + 승인 상태.
 *
 * Response 200:
 *   {
 *     employee: { id, name, department, job_grade, tenure_months, hire_date },
 *     latest_record: {
 *       id, evaluated_at,
 *       risk_level, risk_score,
 *       behavior_signals: { ... },        // 피처별 값 (보호 특성 제외)
 *       primary_risk_factors: ["..."],
 *       recommendation: { ... },           // ai_recommendations 의 5-필드 JSON
 *       recommendation_status: 'PENDING' | 'APPROVED' | 'MODIFIED' | 'REJECTED',
 *       confidence: number
 *     },
 *     history: [{ evaluated_at, risk_level, risk_score }],
 *     pending_approval: { recommendationId, ... } | null
 *   }
 *
 * Response 404: 직원 미존재
 * Response 422: 직원이 신입(3개월 미만) 또는 비활성 → "INSUFFICIENT_DATA"
 */
router.get('/:employeeId', retentionController.getEmployeeRisk);

/**
 * POST /api/v1/retention/:id/approve
 *
 * 리텐션 액션 승인/수정/거부.
 *
 * URL Param:
 *   :id = recommendation_id (ai_recommendations.id)
 *
 * Request body:
 *   {
 *     decision: 'APPROVED' | 'MODIFIED' | 'REJECTED',
 *     modified_content?: { recommended_actions: [...] },  // MODIFIED 시 필수
 *     reason?: string                                      // REJECTED/MODIFIED 시 필수
 *   }
 *
 * Response 200:
 *   {
 *     recommendationId, status, reviewedAt,
 *     scheduledActions: [{ type, urgency, scheduled_for }]   // APPROVED/MODIFIED 시 워크플로우에 등록된 후속 액션
 *   }
 *
 * - 결정 처리 후 approval_history 행이 생성된다.
 * - APPROVED/MODIFIED 시 ai-workflow 모듈에 액션 실행 요청을 발신한다
 *   (urgency: '즉시'/'1주'/'1개월' → workflow 모듈의 우선순위 매핑).
 * - REJECTED 시 후속 액션은 실행되지 않으며 사유는 프롬프트 개선 사이클에 사용된다.
 */
router.post('/:id/approve', retentionController.approveRetentionAction);

module.exports = router;
