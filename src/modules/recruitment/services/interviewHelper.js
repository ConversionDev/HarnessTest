/**
 * 면접 질문 생성 서비스
 *
 * 후보자의 이력서 분석 결과와 JD 를 바탕으로 직무 역량 검증을 위한
 * 행동 기반(STAR) 면접 질문을 생성한다.
 *
 * 표준 응답 구조의 recommendation 에 채용 전용 필드를 포함:
 *   { questions: [{ question, purpose, category }] }
 */

'use strict';

const { callClaude } = require('../../../lib/claude-client/callClaude');

const INTERVIEW_SYSTEM_PROMPT = `
당신은 채용 면접 설계 AI 어시스턴트다.
후보자의 이력 분석 결과와 JD 를 바탕으로 직무 역량을 검증하는 면접 질문을 생성한다.

[원칙]
1. 모든 질문은 행동 기반(STAR: Situation-Task-Action-Result)으로 구체적이어야 한다.
2. 성별, 나이, 가족관계, 종교, 정치적 견해, 출신 지역·학교 등 직무와 무관한 차별적 질문은 절대 생성하지 않는다.
3. JD 의 요구 역량과 후보자가 부족하다고 분석된 영역(missing_skills)을 우선 검증한다.
4. 질문 5개를 생성하되, 각 질문은 서로 다른 역량을 검증해야 한다.

[recommendation 필드 구조 - 면접 질문 전용]
{
  "questions": [
    {
      "question": "구체적인 질문 내용",
      "purpose":  "이 질문으로 검증하려는 역량/요인",
      "category": "TECHNICAL" | "BEHAVIORAL" | "PROBLEM_SOLVING" | "COLLABORATION" | "LEADERSHIP"
    }
  ]
}
질문은 정확히 5개를 생성한다.
`;

/**
 * 면접 질문 자동 생성.
 * @param {object} input
 * @param {string} input.jd
 * @param {object} input.resume_analysis  resumeAnalyzer recommendation
 * @param {object} [input.scoring_result] candidateScorer recommendation (missing_skills 활용)
 * @returns {Promise<{ parsed: object, raw: string, metadata: object }>}
 */
async function generateInterviewQuestions({ jd, resume_analysis, scoring_result }) {
  if (!jd) throw new Error('generateInterviewQuestions: jd 필수');
  if (!resume_analysis) {
    throw new Error('generateInterviewQuestions: resume_analysis 필수');
  }

  const userContent = JSON.stringify({
    jd,
    resume_analysis,
    scoring_result: scoring_result || null
  });

  const result = await callClaude(INTERVIEW_SYSTEM_PROMPT, userContent, {
    module: 'RECRUITMENT',
    maxTokens: 1500,
    temperature: 0.4   // 면접 질문은 다양성이 약간 필요 → 분석/스코어링보다 조금 높임
  });

  const parsed = result?.parsed;
  if (
    !parsed ||
    typeof parsed.confidence !== 'number' ||
    !parsed.recommendation ||
    !Array.isArray(parsed.recommendation.questions)
  ) {
    throw new Error('generateInterviewQuestions: 표준 응답 구조가 아니다.');
  }

  return result;
}

module.exports = {
  generateInterviewQuestions,
  INTERVIEW_SYSTEM_PROMPT
};
