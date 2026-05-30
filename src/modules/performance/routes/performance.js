/**
 * src/modules/performance/routes/performance.js
 *
 * Express 라우터 — 성과평가 자동화 모듈 엔드포인트 정의.
 *
 * 모든 라우트는 API Gateway 의 인증/인가 미들웨어를 거친 후 호출된다.
 * 라우트 핸들러는 controllers/performanceController.js 에 위임한다.
 */

'use strict';

const express = require('express');
const performanceController = require('../controllers/performanceController');

const router = express.Router();

/**
 * POST /api/v1/performance/generate-draft
 *
 * 평가 초안 생성 — Claude API 호출 → ai_recommendations 에 status=PENDING 으로 저장.
 *
 * Request body:
 *   {
 *     employeeId: number,
 *     evaluatorId: number,
 *     periodYear: number,
 *     periodType: 'H1'|'H2'|'Q1'|'Q2'|'Q3'|'Q4'|'ANNUAL'
 *   }
 *
 * Response 201:
 *   {
 *     evaluationId: number,
 *     recommendationId: number,
 *     status: 'PENDING',
 *     aiDraft: { grade, draft_comment, strengths, development_areas },
 *     confidence: number
 *   }
 *
 * 데이터가 불충분하면 422 ("INSUFFICIENT_DATA") 를 반환하고 수동 평가 대기열로 분기한다.
 */
router.post('/generate-draft', performanceController.generateDraft);

/**
 * GET /api/v1/performance/pending
 *
 * 승인 대기 목록 — status=PENDING 인 성과평가 추천을 페이지네이션하여 반환.
 *
 * Query:
 *   page=1
 *   pageSize=20
 *   departmentId? (선택 필터)
 *   evaluatorId?  (선택 필터)
 *   minConfidence? (선택 필터, 0~1)
 *
 * Response 200:
 *   {
 *     items: [{
 *       recommendationId, evaluationId, employee: {...},
 *       period: { year, type }, aiDraft: {...}, confidence, createdAt
 *     }],
 *     page, pageSize, total
 *   }
 */
router.get('/pending', performanceController.listPending);

/**
 * GET /api/v1/performance/stats
 *
 * AI 초안 vs 최종 결정 비교 통계 — 일관성/편향성 모니터링용.
 *
 * Query:
 *   periodYear=2026
 *   periodType=H1
 *   departmentId? (선택 필터)
 *
 * Response 200:
 *   {
 *     totalEvaluations, finalized, pending,
 *     grade_match_rate,            // ai_draft_grade == final_grade 비율
 *     avg_confidence,
 *     grade_distribution: {
 *       ai_draft:   { S, A, B, C, D },
 *       final:      { S, A, B, C, D }
 *     },
 *     by_department: [...]         // 부서별 일치율, 평균 신뢰도
 *     two_grade_gap_alerts: number // AI 초안과 최종 결과가 2등급 이상 차이난 건수
 *   }
 */
router.get('/stats', performanceController.getStats);

module.exports = router;
