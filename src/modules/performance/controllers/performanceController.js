/**
 * src/modules/performance/controllers/performanceController.js
 *
 * 성과평가 모듈 컨트롤러 — HTTP 요청/응답을 처리하고
 * 서비스 계층(dataAggregator, feedbackSummarizer, evaluationDrafter,
 * scoreNormalizer)을 오케스트레이션한다.
 *
 * 핵심 흐름 (generate-draft):
 *   1. 입력 검증 (employeeId, evaluatorId, periodYear, periodType)
 *   2. dataAggregator.aggregatePerformanceData() — 정량/정성 데이터 수집
 *   3. scoreNormalizer.normalize() — 부서·직급 간 KPI 난이도 보정
 *   4. feedbackSummarizer.summarize() — 동료 피드백 Claude 요약
 *   5. evaluationDrafter.generateDraft() — 평가 초안 + 등급 추천
 *   6. evaluations 행 생성 + ai_recommendations 에 status=PENDING 저장
 *   7. 알림 발송 (DAILY 배치) + 응답 반환
 *
 * 모든 Claude 응답은 01_ai_strategy.md 의 표준 5-필드 JSON 구조를 따른다.
 */

'use strict';

const dataAggregator = require('../services/dataAggregator');
const feedbackSummarizer = require('../services/feedbackSummarizer');
const evaluationDrafter = require('../services/evaluationDrafter');
const scoreNormalizer = require('../services/scoreNormalizer');
const Evaluation = require('../models/Evaluation');

// 외부 공통 패키지 — 실제 import 경로는 monorepo 구성에 맞춰 조정
// const { recommendationStore } = require('@hr-ai/recommendation-store');
// const { notify } = require('@hr-ai/notification-service');
// const { recordApproval } = require('@hr-ai/audit-logger');
const recommendationStore = require('../../../shared/recommendationStore');
const notificationService = require('../../../shared/notificationService');

const MODULE_TYPE = 'PERFORMANCE';

// 최소 데이터 임계치 — 미달 시 "데이터 부족" 플래그 후 수동 대기열로 이동
const MIN_KPI_COUNT = 1;
const MIN_FEEDBACK_COUNT = 1;

/**
 * POST /api/v1/performance/generate-draft
 */
async function generateDraft(req, res, next) {
  try {
    const { employeeId, evaluatorId, periodYear, periodType } = req.body || {};

    // 1) 입력 검증
    const validationError = validateDraftRequest({ employeeId, evaluatorId, periodYear, periodType });
    if (validationError) {
      return res.status(400).json({ error: 'INVALID_REQUEST', message: validationError });
    }

    // 평가 기간 시작/종료 계산
    const { periodStart, periodEnd } = computePeriodRange(periodYear, periodType);

    // 2) 데이터 집계
    const aggregated = await dataAggregator.aggregatePerformanceData(
      employeeId,
      periodStart,
      periodEnd
    );

    // 데이터 충분성 검사
    if (
      !aggregated.kpi_achievement ||
      aggregated.kpi_achievement.records.length < MIN_KPI_COUNT ||
      (aggregated.peer_feedback || []).length < MIN_FEEDBACK_COUNT
    ) {
      // "데이터 부족" 플래그 후 수동 평가 대기열로 이동
      const evaluation = await Evaluation.create({
        employee_id: employeeId,
        evaluator_id: evaluatorId,
        period_year: periodYear,
        period_type: periodType,
        kpi_data: aggregated.kpi_achievement?.records || [],
        peer_feedback: aggregated.peer_feedback || [],
        self_assessment: aggregated.self_evaluation || null,
        ai_draft_grade: null,
        ai_draft_comment: null
      });
      return res.status(422).json({
        error: 'INSUFFICIENT_DATA',
        message: '성과 데이터가 부족합니다. 수동 평가 대기열로 이동되었습니다.',
        evaluationId: evaluation.id,
        missing: {
          kpi_records: (aggregated.kpi_achievement?.records || []).length,
          peer_feedback: (aggregated.peer_feedback || []).length
        }
      });
    }

    // 3) 부서·직급 간 KPI 난이도 보정 (정규화)
    const normalized = await scoreNormalizer.normalize({
      employeeId,
      rawAchievement: aggregated.kpi_achievement.overall_rate,
      departmentId: aggregated.employee_meta.department_id,
      jobGradeId: aggregated.employee_meta.job_grade_id
    });

    // 4) 동료 피드백 Claude 요약 (편중 방지)
    const feedbackSummary = await feedbackSummarizer.summarize(
      aggregated.peer_feedback,
      { employeeId }
    );

    // 5) 평가 초안 + 등급 추천 (Claude API)
    const draftResult = await evaluationDrafter.generateDraft({
      employee: aggregated.employee_meta,
      kpi: aggregated.kpi_achievement,
      normalized_score: normalized,
      project_contributions: aggregated.project_contributions,
      peer_feedback_summary: feedbackSummary.parsed,
      self_assessment: aggregated.self_evaluation,
      attendance_rate: aggregated.attendance_rate,
      previous_grade: aggregated.previous_grade,
      previous_kpi: aggregated.previous_kpi
    });

    // draftResult.parsed = { recommendation: {...}, confidence, reasoning, key_factors, caution }
    const aiResponse = draftResult.parsed;
    const recommendation = aiResponse.recommendation;

    // 6) 트랜잭션: evaluations + ai_recommendations 동시 생성
    const evaluation = await Evaluation.create({
      employee_id: employeeId,
      evaluator_id: evaluatorId,
      period_year: periodYear,
      period_type: periodType,
      kpi_data: aggregated.kpi_achievement.records,
      peer_feedback: aggregated.peer_feedback,
      self_assessment: aggregated.self_evaluation || null,
      ai_draft_grade: recommendation.grade,
      ai_draft_comment: recommendation.draft_comment
    });

    const rec = await recommendationStore.create({
      module_type: MODULE_TYPE,
      target_id: evaluation.id,
      recommendation_json: aiResponse,
      confidence_score: aiResponse.confidence,
      metadata: draftResult.metadata,
      status: 'PENDING'
    });

    // 7) 평가자에게 알림 발송 (DAILY 배치)
    await notificationService.notify({
      recipientId: evaluatorId,
      urgency: 'DAILY',
      moduleType: MODULE_TYPE,
      title: '성과평가 초안 생성 완료',
      body: `${aggregated.employee_meta.name} (${periodYear} ${periodType}) 평가 초안이 준비되었습니다. 추천 등급: ${recommendation.grade}`,
      actionUrl: `/performance/drafts/${rec.id}`,
      recommendationId: rec.id
    });

    return res.status(201).json({
      evaluationId: evaluation.id,
      recommendationId: rec.id,
      status: 'PENDING',
      aiDraft: {
        grade: recommendation.grade,
        draft_comment: recommendation.draft_comment,
        strengths: recommendation.strengths,
        development_areas: recommendation.development_areas,
        growth_vs_previous: recommendation.growth_vs_previous
      },
      confidence: aiResponse.confidence,
      reasoning: aiResponse.reasoning,
      key_factors: aiResponse.key_factors,
      caution: aiResponse.caution
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/performance/pending
 */
async function listPending(req, res, next) {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const pageSize = Math.min(parseInt(req.query.pageSize, 10) || 20, 100);
    const filters = {
      departmentId: req.query.departmentId ? parseInt(req.query.departmentId, 10) : null,
      evaluatorId: req.query.evaluatorId ? parseInt(req.query.evaluatorId, 10) : null,
      minConfidence: req.query.minConfidence ? parseFloat(req.query.minConfidence) : null
    };

    const result = await recommendationStore.listPending({
      moduleType: MODULE_TYPE,
      page,
      pageSize,
      filters
    });

    // result.items 를 evaluations + employees 와 조인하여 응답 가공
    const items = await Evaluation.enrichForReview(result.items);

    return res.status(200).json({
      items,
      page,
      pageSize,
      total: result.total
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/performance/stats
 */
async function getStats(req, res, next) {
  try {
    const periodYear = parseInt(req.query.periodYear, 10);
    const periodType = req.query.periodType;
    const departmentId = req.query.departmentId ? parseInt(req.query.departmentId, 10) : null;

    if (!periodYear || !periodType) {
      return res.status(400).json({
        error: 'INVALID_REQUEST',
        message: 'periodYear, periodType is required'
      });
    }

    const stats = await Evaluation.computeAiVsFinalStats({
      periodYear,
      periodType,
      departmentId
    });

    return res.status(200).json(stats);
  } catch (err) {
    return next(err);
  }
}

// ───────────────────────── helpers ─────────────────────────

function validateDraftRequest({ employeeId, evaluatorId, periodYear, periodType }) {
  if (!Number.isInteger(employeeId)) return 'employeeId(integer) is required';
  if (!Number.isInteger(evaluatorId)) return 'evaluatorId(integer) is required';
  if (!Number.isInteger(periodYear) || periodYear < 2000) return 'periodYear is invalid';
  const validPeriods = ['H1', 'H2', 'Q1', 'Q2', 'Q3', 'Q4', 'ANNUAL'];
  if (!validPeriods.includes(periodType)) {
    return `periodType must be one of ${validPeriods.join(',')}`;
  }
  return null;
}

function computePeriodRange(year, type) {
  const map = {
    H1: ['01-01', '06-30'],
    H2: ['07-01', '12-31'],
    Q1: ['01-01', '03-31'],
    Q2: ['04-01', '06-30'],
    Q3: ['07-01', '09-30'],
    Q4: ['10-01', '12-31'],
    ANNUAL: ['01-01', '12-31']
  };
  const [start, end] = map[type];
  return {
    periodStart: `${year}-${start}`,
    periodEnd: `${year}-${end}`
  };
}

module.exports = {
  generateDraft,
  listPending,
  getStats
};
