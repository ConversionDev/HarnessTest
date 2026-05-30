/**
 * 이력서 분석 서비스
 *
 * 01_ai_strategy.md 의 callClaude() 표준 호출 패턴을 사용한다.
 * 시스템 프롬프트에 성별·나이·출신 학교 배제 지침을 명시한다.
 * 응답은 표준 5필드 (recommendation, confidence, reasoning, key_factors, caution)
 * 구조를 따른다. recommendation 객체에 채용 전용 필드를 추가한다.
 */

'use strict';

const { callClaude } = require('../../../lib/claude-client/callClaude');

/**
 * 이력서 분석용 시스템 프롬프트.
 * 01_ai_strategy.md §3.1 채용 모듈 시스템 프롬프트와 정렬한다.
 */
const RESUME_SYSTEM_PROMPT = `
당신은 채용 이력서 분석 AI 어시스턴트다.
주어진 이력서 텍스트에서 직무 관련 정보만 구조화해 추출한다.

[원칙 - 편향성 방지]
1. 성별, 나이, 생년월일, 출신 학교의 명성·서열은 추출하지 않고 판단에도 사용하지 않는다.
2. 사진·주소·연락처 등 직무와 무관한 개인 식별 정보는 무시한다.
3. 학력은 "최종 학위 수준"(고졸/학사/석사/박사)만 추출하고, 학교 이름은 사용하지 않는다.
4. JD(직무기술서)에 명시되지 않은 요건으로 가점·감점하지 않는다.
5. 정보가 모호하면 confidence 를 낮추고 caution 에 이유를 명시한다.

[recommendation 필드 구조 - 채용 분석 전용]
{
  "skills": [추출된 기술 스택 목록],
  "experience_years": <전체 경력 연수 - 숫자>,
  "key_experiences": [핵심 경험 요약 3~5개],
  "education_level": "고졸" | "학사" | "석사" | "박사" | "기타",
  "notable_achievements": [정량적으로 드러나는 주요 성과]
}
`;

/**
 * 이력서 텍스트를 Claude 로 분석한다.
 * @param {string} resumeText 이력서 본문 (사전 PII 마스킹된 텍스트 권장)
 * @returns {Promise<{ parsed: object, raw: string, metadata: object }>}
 *   parsed 는 callClaude 표준 응답 구조:
 *   { recommendation: {skills,...}, confidence, reasoning, key_factors, caution }
 */
async function analyzeResume(resumeText) {
  if (!resumeText || typeof resumeText !== 'string') {
    throw new Error('analyzeResume: resumeText 가 비어 있다.');
  }

  const userContent = JSON.stringify({ resume: resumeText });

  const result = await callClaude(RESUME_SYSTEM_PROMPT, userContent, {
    module: 'RECRUITMENT',
    maxTokens: 2000,
    temperature: 0.2
  });

  // 표준 응답 검증
  if (!result?.parsed || typeof result.parsed !== 'object') {
    throw new Error('analyzeResume: Claude 응답 파싱 실패');
  }
  const { recommendation, confidence } = result.parsed;
  if (!recommendation || typeof confidence !== 'number') {
    throw new Error('analyzeResume: 표준 응답 구조가 아니다.');
  }

  return result;
}

module.exports = {
  analyzeResume,
  RESUME_SYSTEM_PROMPT
};
