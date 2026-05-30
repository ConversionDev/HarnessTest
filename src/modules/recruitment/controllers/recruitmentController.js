/**
 * 채용 모듈 컨트롤러
 *
 * 책임:
 * - 요청 파라미터 검증
 * - 서비스 호출 (resumeAnalyzer, candidateScorer, interviewHelper)
 * - ai_recommendations 테이블에 표준 구조로 저장 (module_type='RECRUITMENT')
 * - applications 테이블의 fit_score / status 동기화
 * - 승인/거부 시 ai_recommendations.status 갱신 + approval_history 기록
 *
 * 의존성은 req.app.locals 또는 컨트롤러 팩토리로 주입한다.
 * 기본은 src/lib/ 하위의 공용 라이브러리를 require 한다.
 */

'use strict';

const Application = require('../models/Application');
const { APPLICATION_STATUS } = Application;
const { analyzeResume } = require('../services/resumeAnalyzer');
const { scoreCandidate, checkBias } = require('../services/candidateScorer');
const { generateInterviewQuestions } = require('../services/interviewHelper');

const recommendationStore = require('../../../lib/recommendation-store');

/**
 * POST /api/v1/recruitment/analyze
 * 입력: { application_id }  또는  { resume_text, jd, required_skills, preferred_skills, candidate_name, candidate_email, job_posting_id, job_title }
 *
 * 처리:
 * 1) 지원서 조회/생성
 * 2) status = AI_SCREENING
 * 3) 이력서 분석 (Claude)
 * 4) 적합도 스코어링 (Claude) — 편향성 사전 검사 포함
 * 5) ai_recommendations 에 PENDING 으로 저장
 * 6) applications.fit_score / status = PENDING_REVIEW
 */
async function analyze(req, res, next) {
  const db = req.app.locals.db;
  try {
    let application;

    if (req.body.application_id) {
      application = await Application.findById(db, req.body.application_id);
      if (!application) {
        return res.status(404).json({ error: 'application_not_found' });
      }
    } else {
      // 신규 지원서 생성
      const required = ['resume_text', 'jd', 'candidate_name', 'candidate_email',
                        'job_posting_id', 'job_title'];
      for (const k of required) {
        if (!req.body[k]) return res.status(400).json({ error: `missing_${k}` });
      }
      application = await Application.create(db, {
        candidate_name:  req.body.candidate_name,
        candidate_email: req.body.candidate_email,
        candidate_phone: req.body.candidate_phone,
        job_posting_id:  req.body.job_posting_id,
        job_title:       req.body.job_title,
        resume_text:     req.body.resume_text,
        resume_file_url: req.body.resume_file_url,
        jd_snapshot:     req.body.jd,
        status:          APPLICATION_STATUS.AI_SCREENING
      });
    }

    const jd               = req.body.jd               || application.jdSnapshot;
    const requiredSkills   = req.body.required_skills  || [];
    const preferredSkills  = req.body.preferred_skills || [];

    // (선택) 사전 편향 검사 — scoreCandidate 가 한 번 더 검사하지만,
    // 이력서 분석 호출 비용을 아끼기 위해 여기서 먼저 차단한다.
    try {
      checkBias([jd, ...requiredSkills, ...preferredSkills].join('\n'));
    } catch (e) {
      if (e.code === 'BIAS_DETECTED') {
        return res.status(422).json({
          error: 'bias_detected',
          message: e.message,
          found_keywords: e.foundKeywords
        });
      }
      throw e;
    }

    // 1) AI_SCREENING 으로 전환
    await Application.updateStatus(db, application.id, APPLICATION_STATUS.AI_SCREENING);

    // 2) 이력서 분석
    const resumeResult = await analyzeResume(application.resumeText);

    // 3) 적합도 스코어링
    const scoreResult = await scoreCandidate({
      jd,
      required_skills: requiredSkills,
      preferred_skills: preferredSkills,
      resume_analysis: resumeResult.parsed.recommendation
    });

    // 4) ai_recommendations 에 통합 저장 (표준 5필드 구조)
    //    recommendation 안에 분석+스코어링 결과를 함께 담는다.
    const combinedRecommendation = {
      ...scoreResult.parsed.recommendation,           // decision, fit_score, matched_skills, missing_skills
      resume_analysis: resumeResult.parsed.recommendation  // skills, experience_years, ...
    };
    const combinedParsed = {
      recommendation: combinedRecommendation,
      confidence:     scoreResult.parsed.confidence,
      reasoning:      scoreResult.parsed.reasoning,
      key_factors:    scoreResult.parsed.key_factors,
      caution:        scoreResult.parsed.caution ?? null
    };

    const combinedMetadata = {
      resume_analysis_metadata: resumeResult.metadata,
      scoring_metadata:         scoreResult.metadata,
      flagged:                  scoreResult.flagged === true,
      flag_reason:              scoreResult.metadata?.flag_reason ?? null
    };

    const recommendation = await recommendationStore.create(db, {
      module_type:         'RECRUITMENT',
      target_id:           application.id,
      recommendation_json: combinedParsed,
      confidence_score:    combinedParsed.confidence,
      metadata:            combinedMetadata,
      status:              'PENDING'
    });

    // 5) 지원서 동기화
    await Application.updateAiResult(db, application.id, {
      fitScore: combinedRecommendation.fit_score ?? null,
      status:   APPLICATION_STATUS.PENDING_REVIEW
    });

    return res.status(201).json({
      application_id:   application.id,
      recommendation_id: recommendation.id,
      status:           'PENDING',
      confidence:       combinedParsed.confidence,
      flagged:          combinedMetadata.flagged,
      recommendation:   combinedParsed
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/v1/recruitment/pending
 * 승인 대기 중인 채용 AI 추천 목록.
 * ai_recommendations 에서 module_type='RECRUITMENT', status='PENDING' 만 조회한다.
 *
 * Query: ?limit=20&offset=0&min_confidence=0.0
 */
async function listPending(req, res, next) {
  const db = req.app.locals.db;
  try {
    const limit  = Math.min(parseInt(req.query.limit, 10)  || 20, 100);
    const offset = parseInt(req.query.offset, 10) || 0;
    const minConfidence = req.query.min_confidence
      ? parseFloat(req.query.min_confidence) : null;

    const items = await recommendationStore.listPending(db, {
      module_type:    'RECRUITMENT',
      limit,
      offset,
      min_confidence: minConfidence
    });

    return res.json({
      module_type: 'RECRUITMENT',
      count:       items.length,
      items
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/recruitment/:id/interview-questions
 * :id 는 application_id.
 * 해당 지원서의 이력서 분석 결과(ai_recommendations) 를 가져와 면접 질문 생성.
 * 결과는 별도의 ai_recommendations 레코드로 저장(같은 target_id, recommendation 의
 * subtype 을 metadata.subtype = 'INTERVIEW_QUESTIONS' 로 구분).
 */
async function createInterviewQuestions(req, res, next) {
  const db = req.app.locals.db;
  try {
    const applicationId = parseInt(req.params.id, 10);
    if (!applicationId) return res.status(400).json({ error: 'invalid_application_id' });

    const application = await Application.findById(db, applicationId);
    if (!application) return res.status(404).json({ error: 'application_not_found' });

    // 가장 최근 PENDING/APPROVED 스코어링 추천을 가져와서 입력으로 사용
    const screening = await recommendationStore.findLatestForTarget(db, {
      module_type: 'RECRUITMENT',
      target_id:   applicationId,
      subtype:     null   // 일반 스크리닝 (subtype 없는 것)
    });
    if (!screening) {
      return res.status(409).json({ error: 'screening_not_found' });
    }

    const screeningRec = screening.recommendation_json?.recommendation || {};
    const resumeAnalysis = screeningRec.resume_analysis || null;
    if (!resumeAnalysis) {
      return res.status(409).json({ error: 'resume_analysis_missing' });
    }

    const result = await generateInterviewQuestions({
      jd:              application.jdSnapshot,
      resume_analysis: resumeAnalysis,
      scoring_result:  {
        decision:        screeningRec.decision,
        fit_score:       screeningRec.fit_score,
        matched_skills:  screeningRec.matched_skills,
        missing_skills:  screeningRec.missing_skills
      }
    });

    const recommendation = await recommendationStore.create(db, {
      module_type:         'RECRUITMENT',
      target_id:           applicationId,
      recommendation_json: result.parsed,
      confidence_score:    result.parsed.confidence,
      metadata: {
        ...(result.metadata || {}),
        subtype: 'INTERVIEW_QUESTIONS',
        screening_recommendation_id: screening.id
      },
      status: 'PENDING'
    });

    return res.status(201).json({
      application_id:    applicationId,
      recommendation_id: recommendation.id,
      questions:         result.parsed.recommendation.questions,
      confidence:        result.parsed.confidence
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/v1/recruitment/:id/approve
 * :id 는 recommendation_id (ai_recommendations.id).
 * Body: { decision: 'APPROVED'|'MODIFIED'|'REJECTED', actor_id, reason?, modified_content? }
 *
 * 처리:
 * - ai_recommendations.status / reviewed_by / reviewed_at / review_note 갱신
 * - approval_history 에 감사 기록 INSERT
 * - 결과가 APPROVED 또는 MODIFIED 이고 decision=PASS → applications.status=INTERVIEW
 *   REJECTED 또는 decision=FAIL → applications.status=REJECTED
 */
async function approve(req, res, next) {
  const db = req.app.locals.db;
  try {
    const recommendationId = parseInt(req.params.id, 10);
    if (!recommendationId) return res.status(400).json({ error: 'invalid_recommendation_id' });

    const { decision, actor_id, reason, modified_content } = req.body || {};
    if (!['APPROVED', 'MODIFIED', 'REJECTED'].includes(decision)) {
      return res.status(400).json({ error: 'invalid_decision' });
    }
    if (!actor_id) return res.status(400).json({ error: 'missing_actor_id' });
    if (decision === 'REJECTED' && !reason) {
      return res.status(400).json({ error: 'reason_required_for_rejected' });
    }
    if (decision === 'MODIFIED' && !modified_content) {
      return res.status(400).json({ error: 'modified_content_required' });
    }

    const recommendation = await recommendationStore.findById(db, recommendationId);
    if (!recommendation || recommendation.module_type !== 'RECRUITMENT') {
      return res.status(404).json({ error: 'recommendation_not_found' });
    }
    if (recommendation.status !== 'PENDING') {
      return res.status(409).json({
        error: 'already_reviewed',
        current_status: recommendation.status
      });
    }

    // 1) 추천 상태 갱신 + 감사 이력 기록 — recommendation-store 가 트랜잭션으로 처리
    const updated = await recommendationStore.review(db, {
      recommendation_id: recommendationId,
      action:            decision,         // 'APPROVED' | 'MODIFIED' | 'REJECTED'
      actor_id,
      reason:            reason || null,
      modified_content:  modified_content || null
    });

    // 2) applications 후속 상태 전이
    //    스크리닝 추천(subtype 없음) 인 경우에만 application 상태를 변경한다.
    const subtype = recommendation.metadata?.subtype || null;
    if (subtype === null) {
      const finalRec = decision === 'MODIFIED'
        ? (modified_content?.recommendation ?? recommendation.recommendation_json.recommendation)
        : recommendation.recommendation_json.recommendation;

      let nextStatus = null;
      if (decision === 'REJECTED' || finalRec?.decision === 'FAIL') {
        nextStatus = APPLICATION_STATUS.REJECTED;
      } else if (finalRec?.decision === 'PASS') {
        nextStatus = APPLICATION_STATUS.INTERVIEW;
      } else if (finalRec?.decision === 'HOLD') {
        nextStatus = APPLICATION_STATUS.PENDING_REVIEW; // 유지
      }
      if (nextStatus) {
        await Application.updateStatus(db, recommendation.target_id, nextStatus);
      }
    }

    return res.json({
      recommendation_id: recommendationId,
      status:            updated.status,
      reviewed_by:       updated.reviewed_by,
      reviewed_at:       updated.reviewed_at
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  analyze,
  listPending,
  createInterviewQuestions,
  approve
};
