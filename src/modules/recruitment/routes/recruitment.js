/**
 * 채용 모듈 라우터 (Express)
 *
 * 마운트 경로: /api/v1/recruitment
 *  - POST   /analyze                          이력서 분석 + 스코어링 (PENDING 저장)
 *  - GET    /pending                          승인 대기 목록
 *  - POST   /:id/interview-questions          면접 질문 생성 (:id = application_id)
 *  - POST   /:id/approve                      서류 결과 승인/수정/거부 (:id = recommendation_id)
 *
 * 인증·인가는 상위 API Gateway 의 JWT 미들웨어가 처리한다고 가정한다.
 */

'use strict';

const express = require('express');
const controller = require('../controllers/recruitmentController');

const router = express.Router();

router.post('/analyze',                       controller.analyze);
router.get ('/pending',                       controller.listPending);
router.post('/:id/interview-questions',       controller.createInterviewQuestions);
router.post('/:id/approve',                   controller.approve);

module.exports = router;
