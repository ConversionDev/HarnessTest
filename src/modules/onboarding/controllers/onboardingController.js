/**
 * onboardingController.js
 *
 * 온보딩 모듈 HTTP 컨트롤러.
 * 라우터(routes/onboarding.js) 에서 호출되며, 서비스 계층으로 위임한다.
 *
 * Human-in-the-loop 흐름(01_architecture.md §4):
 *   1) Claude 호출 → 2) ai_recommendations 저장(PENDING)
 *     → 3) onboarding_plans 도 DRAFT 로 저장 → 4) HR 알림 (라우터에서 처리)
 *
 * 의존성은 req.app.locals 에 주입된 객체에서 가져온다:
 *   - req.app.locals.db                : pg.Pool
 *   - req.app.locals.recommendationStore (옵션) : ai_recommendations 저장소
 *   - req.app.locals.notifier            (옵션)
 *   - req.app.locals.eventBus            (옵션)
 *   - req.app.locals.knowledgeBase       (옵션) Q&A 지식베이스 (배열 또는 Provider)
 */

'use strict';

const OnboardingPlan       = require('../models/OnboardingPlan');
const curriculumGenerator  = require('../services/curriculumGenerator');
const qaResponder          = require('../services/qaResponder');
const trainingRecommender  = require('../services/trainingRecommender');
const progressTracker      = require('../services/progressTracker');

const MODULE_TYPE = 'ONBOARDING';

/* ---------------------------------------------------------------------- */
/* 내부 유틸                                                               */
/* ---------------------------------------------------------------------- */

/** 추천 저장소가 주입되지 않은 환경에서도 동작하도록 안전 처리. */
async function persistRecommendation(req, { targetId, parsedResponse }) {
  const store = req.app?.locals?.recommendationStore;
  if (!store || typeof store.create !== 'function') return null;
  return store.create({
    module_type:         MODULE_TYPE,
    target_id:           targetId,
    recommendation_json: {
      recommendation: parsedResponse.recommendation,
      confidence:     parsedResponse.confidence,
      reasoning:      parsedResponse.reasoning,
      key_factors:    parsedResponse.key_factors,
      caution:        parsedResponse.caution
    },
    confidence_score: parsedResponse.confidence,
    metadata:         parsedResponse.metadata ?? {},
    status:           'PENDING'
  });
}

/** Q&A 로그 저장 (옵션). */
async function logQna(req, { planId, question, answer, confidence, escalated }) {
  const db = req.app?.locals?.db;
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO onboarding_qa_logs
         (onboarding_plan_id, question, ai_answer, confidence, escalated_to_human)
       VALUES ($1,$2,$3,$4,$5)`,
      [planId, question, answer, confidence, escalated === true]
    );
    if (planId) await OnboardingPlan.incrementQaCount(db, planId);
  } catch (err) {
    // 로깅 실패가 응답을 막아서는 안 됨
    req.app?.locals?.logger?.warn?.('QnA 로그 저장 실패', err);
  }
}

/** 지식베이스 로딩. 배열 또는 함수 형태 모두 지원. */
async function loadKnowledgeBase(req, question) {
  const kb = req.app?.locals?.knowledgeBase;
  if (!kb) return [];
  if (Array.isArray(kb)) return kb;
  if (typeof kb.search === 'function') return kb.search(question);
  if (typeof kb === 'function')        return kb(question);
  return [];
}

/* ---------------------------------------------------------------------- */
/* 1. 개인화 커리큘럼 생성                                                  */
/* ---------------------------------------------------------------------- */

/**
 * POST /api/v1/onboarding/generate-plan
 *
 * 요청 body:
 *   {
 *     employee_id, job_title, department,
 *     experience_years, required_skills, skill_assessment,
 *     internal_resources?, language?, start_date?, target_end_date?
 *   }
 */
async function generatePlan(req, res, next) {
  try {
    const body = req.body || {};
    if (!body.employee_id || !body.job_title || !body.department) {
      return res.status(400).json({
        error: 'employee_id, job_title, department 필수'
      });
    }

    const aiResult = await curriculumGenerator.generateCurriculum({
      job_title:          body.job_title,
      department:         body.department,
      experience_years:   body.experience_years,
      required_skills:    body.required_skills,
      skill_assessment:   body.skill_assessment,
      internal_resources: body.internal_resources,
      language:           body.language
    });

    const db = req.app?.locals?.db;
    let plan = null;
    if (db) {
      plan = await OnboardingPlan.create(db, {
        employee_id:      body.employee_id,
        job_profile:      {
          job_title:        body.job_title,
          department:       body.department,
          experience_years: body.experience_years ?? null,
          required_skills:  body.required_skills  ?? []
        },
        skill_assessment: body.skill_assessment ?? {},
        curriculum:       aiResult.recommendation.curriculum,
        status:           'DRAFT',
        start_date:       body.start_date      ?? null,
        target_end_date:  body.target_end_date ?? null
      });

      await persistRecommendation(req, {
        targetId:       plan.id,
        parsedResponse: aiResult
      });
    }

    return res.status(201).json({
      plan: plan?.toJSON() ?? null,
      ai: {
        recommendation: aiResult.recommendation,
        confidence:     aiResult.confidence,
        reasoning:      aiResult.reasoning,
        key_factors:    aiResult.key_factors,
        caution:        aiResult.caution,
        fallback:       aiResult.fallback === true
      }
    });
  } catch (err) {
    return next(err);
  }
}

/* ---------------------------------------------------------------------- */
/* 2. 신입 직원 Q&A                                                         */
/* ---------------------------------------------------------------------- */

/**
 * POST /api/v1/onboarding/ask
 *
 * 요청 body:
 *   { employee_id?, plan_id?, question, language? }
 */
async function ask(req, res, next) {
  try {
    const { question, plan_id, language } = req.body || {};
    if (!question || typeof question !== 'string' || question.trim().length === 0) {
      return res.status(400).json({ error: 'question 필수' });
    }

    const knowledgeBase = await loadKnowledgeBase(req, question);

    const result = await qaResponder.answerOnboardingQuestion({
      question,
      knowledgeBase,
      language: language || 'ko'
    });

    await logQna(req, {
      planId:     plan_id ?? null,
      question,
      answer:     result.recommendation.answer,
      confidence: result.confidence,
      escalated:  result.escalated === true || result.blocked === true
    });

    return res.json({
      answer:      result.recommendation.answer,
      sources:     result.recommendation.sources     ?? [],
      needs_human: result.recommendation.needs_human === true,
      confidence:  result.confidence,
      reasoning:   result.reasoning,
      caution:     result.caution,
      blocked:     result.blocked === true,
      escalated:   result.escalated === true
    });
  } catch (err) {
    return next(err);
  }
}

/* ---------------------------------------------------------------------- */
/* 3. 진도 현황 조회                                                        */
/* ---------------------------------------------------------------------- */

/**
 * GET /api/v1/onboarding/:employeeId/progress
 */
async function getProgress(req, res, next) {
  try {
    const employeeId = Number(req.params.employeeId);
    if (!Number.isFinite(employeeId)) {
      return res.status(400).json({ error: 'employeeId 잘못된 값' });
    }
    const db = req.app?.locals?.db;
    if (!db) return res.status(503).json({ error: 'DB 미연결' });

    const result = await progressTracker.getProgressByEmployee(db, employeeId);
    if (!result) return res.status(404).json({ error: '해당 직원의 활성 온보딩 계획 없음' });

    return res.json(result);
  } catch (err) {
    return next(err);
  }
}

/* ---------------------------------------------------------------------- */
/* 4. 교육 추천                                                             */
/* ---------------------------------------------------------------------- */

/**
 * GET /api/v1/onboarding/training-recommendations/:employeeId
 *
 * 쿼리 또는 별도 데이터 소스에서 employee/skill_assessment/required_skills/performance_summary 를
 * 가져와 호출. 본 컨트롤러는 req.app.locals.employeeProfileLoader(employeeId) 가 있으면 사용,
 * 없으면 query string 파라미터를 그대로 받는다.
 */
async function getTrainingRecommendations(req, res, next) {
  try {
    const employeeId = Number(req.params.employeeId);
    if (!Number.isFinite(employeeId)) {
      return res.status(400).json({ error: 'employeeId 잘못된 값' });
    }

    const loader = req.app?.locals?.employeeProfileLoader;
    let profile;
    if (typeof loader === 'function') {
      profile = await loader(employeeId);
    } else {
      // 폴백: query string 으로 전달된 JSON 사용
      profile = {
        employee:            safeParseQuery(req.query.employee),
        skill_assessment:    safeParseQuery(req.query.skill_assessment),
        required_skills:     safeParseQuery(req.query.required_skills),
        performance_summary: safeParseQuery(req.query.performance_summary),
        course_catalog:      safeParseQuery(req.query.course_catalog) ?? []
      };
    }

    if (!profile?.employee || !profile?.required_skills) {
      return res.status(400).json({
        error: 'employee + required_skills 정보가 필요합니다 (loader 미설정 시 쿼리로 전달)'
      });
    }

    const result = await trainingRecommender.recommendTraining({
      employee:            profile.employee,
      skill_assessment:    profile.skill_assessment    ?? {},
      required_skills:     profile.required_skills,
      performance_summary: profile.performance_summary,
      course_catalog:      profile.course_catalog      ?? []
    });

    // 활성 계획이 있으면 ai_recommendations 에 함께 기록 (target_id = 계획 id)
    const db = req.app?.locals?.db;
    if (db) {
      const plan = await OnboardingPlan.findActiveByEmployee(db, employeeId);
      if (plan) {
        await persistRecommendation(req, {
          targetId:       plan.id,
          parsedResponse: result
        });
      }
    }

    return res.json({
      employee_id: employeeId,
      recommendation: result.recommendation,
      confidence:     result.confidence,
      reasoning:      result.reasoning,
      key_factors:    result.key_factors,
      caution:        result.caution,
      fallback:       result.fallback === true
    });
  } catch (err) {
    return next(err);
  }
}

function safeParseQuery(val) {
  if (val == null) return undefined;
  if (typeof val === 'object') return val;
  try { return JSON.parse(val); } catch { return undefined; }
}

module.exports = {
  generatePlan,
  ask,
  getProgress,
  getTrainingRecommendations,
  MODULE_TYPE
};
