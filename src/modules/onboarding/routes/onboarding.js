/**
 * routes/onboarding.js
 *
 * 온보딩 모듈 Express 라우터.
 * 인증·인가 미들웨어는 API Gateway 단에서 처리한다고 가정.
 *
 * 마운트 예시:
 *   const onboardingRouter = require('./modules/onboarding/routes/onboarding');
 *   app.use('/api/v1/onboarding', onboardingRouter);
 */

'use strict';

const express = require('express');
const ctl = require('../controllers/onboardingController');

const router = express.Router();

/**
 * POST /api/v1/onboarding/generate-plan
 * 신입 직원 정보를 바탕으로 개인화 온보딩 커리큘럼을 생성한다.
 */
router.post('/generate-plan', ctl.generatePlan);

/**
 * POST /api/v1/onboarding/ask
 * 신입 직원의 질문에 회사 정책·프로세스 지식베이스 기반 AI 응답을 제공한다.
 */
router.post('/ask', ctl.ask);

/**
 * GET /api/v1/onboarding/:employeeId/progress
 * 한 직원의 활성 온보딩 계획 진도 현황 + 지연 판정 결과.
 */
router.get('/:employeeId/progress', ctl.getProgress);

/**
 * GET /api/v1/onboarding/training-recommendations/:employeeId
 * 성과·역량 데이터 기반 개인별 교육 과정 추천.
 */
router.get('/training-recommendations/:employeeId', ctl.getTrainingRecommendations);

module.exports = router;
