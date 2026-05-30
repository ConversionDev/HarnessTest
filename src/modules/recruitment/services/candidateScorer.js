/**
 * 직무 적합도 스코어링 서비스
 *
 * 1) checkBias() 로 JD/스킬 리스트의 편향 유발 키워드를 사전 검출
 * 2) Claude 에 이력서 분석 결과 + JD 를 함께 넘겨 0~100 점수 산정
 * 3) 표준 응답 구조의 recommendation 에 채용 전용 필드 포함
 *    { decision: 'PASS'|'HOLD'|'FAIL', fit_score, matched_skills, missing_skills }
 *
 * 출력 점수가 0 또는 100 인 극단값이면 자동 플래그(flagged=true)를 metadata 에 기록한다.
 */

'use strict';

const { callClaude } = require('../../../lib/claude-client/callClaude');

/** SKILL.md 의 편향 키워드 + 일반적인 차별 표현 확장 */
const BIAS_KEYWORDS = [
  '젊은', '활발한', '남성', '여성',
  '남자', '여자', '미혼', '기혼',
  '○○대 출신', '명문대', '20대', '30대',
  '신입사원처럼', '아저씨', '아주머니'
];

/**
 * JD 에 편향 유발 표현이 있는지 검사한다.
 * 발견 시 Error 를 던지므로 호출자는 try/catch 로 처리한다.
 * @param {string} jobDescription
 */
function checkBias(jobDescription) {
  if (!jobDescription || typeof jobDescription !== 'string') {
    throw new Error('checkBias: jobDescription 이 비어 있다.');
  }
  const found = BIAS_KEYWORDS.filter(kw => jobDescription.includes(kw));
  if (found.length > 0) {
    const err = new Error(
      `편향 가능 표현 발견: ${found.join(', ')} — JD 수정 필요`
    );
    err.code = 'BIAS_DETECTED';
    err.foundKeywords = found;
    throw err;
  }
  return true;
}

const SCORING_SYSTEM_PROMPT = `
당신은 채용 적합도 평가 AI 어시스턴트다.
JD(채용공고)와 후보자의 이력서 분석 결과를 비교해 직무 적합도를 산정한다.

[원칙]
1. 객관적 자격요건 충족도만 평가한다.
2. 이름, 나이, 성별, 출신지, 출신 학교명은 평가에 사용하지 않는다.
3. JD 에 명시되지 않은 요건으로 감점하지 않는다.
4. 데이터가 모호하면 confidence 를 낮추고 caution 에 사유를 명시한다.
5. 최종 결정은 HR 담당자가 한다. 너는 추천만 제공한다.

[입력]
- jd:                    채용 공고 본문
- required_skills:       필수 역량 리스트
- preferred_skills:      우대 역량 리스트
- resume_analysis:       resumeAnalyzer 가 추출한 후보자 프로필
                         { skills, experience_years, key_experiences, education_level, notable_achievements }

[recommendation 필드 구조 - 채용 스코어링 전용]
{
  "decision":         "PASS" | "HOLD" | "FAIL",
  "fit_score":        <0~100 정수>,
  "matched_skills":   [JD 요건 중 충족한 스킬],
  "missing_skills":   [JD 요건 중 부족한 스킬]
}
점수는 직무 관련 역량 충족도만으로 산정하라.
`;

/**
 * 후보자 적합도 스코어링.
 * @param {object} input
 * @param {string} input.jd                채용 공고 본문
 * @param {string[]} [input.required_skills=[]]
 * @param {string[]} [input.preferred_skills=[]]
 * @param {object} input.resume_analysis   resumeAnalyzer 결과의 recommendation 부분
 * @returns {Promise<{ parsed: object, raw: string, metadata: object, flagged: boolean }>}
 */
async function scoreCandidate({
  jd,
  required_skills = [],
  preferred_skills = [],
  resume_analysis
}) {
  if (!jd) throw new Error('scoreCandidate: jd 필수');
  if (!resume_analysis) throw new Error('scoreCandidate: resume_analysis 필수');

  // 1) 편향성 사전 검사 — JD 와 우대/필수 스킬 명세를 모두 검사
  const allText = [jd, ...(required_skills || []), ...(preferred_skills || [])]
    .filter(Boolean)
    .join('\n');
  checkBias(allText);

  // 2) Claude 호출
  const userContent = JSON.stringify({
    jd,
    required_skills,
    preferred_skills,
    resume_analysis
  });
  const result = await callClaude(SCORING_SYSTEM_PROMPT, userContent, {
    module: 'RECRUITMENT',
    maxTokens: 1500,
    temperature: 0.2
  });

  const parsed = result?.parsed;
  if (!parsed || typeof parsed.confidence !== 'number' || !parsed.recommendation) {
    throw new Error('scoreCandidate: 표준 응답 구조가 아니다.');
  }

  // 3) 극단값(0점/100점) 플래그
  const fit = Number(parsed.recommendation.fit_score);
  const flagged =
    Number.isFinite(fit) && (fit <= 0 || fit >= 100);

  // metadata 에 플래그 기록 (recommendation-store 가 그대로 저장)
  result.metadata = {
    ...(result.metadata || {}),
    flagged,
    flag_reason: flagged ? 'EXTREME_SCORE' : null
  };

  return { ...result, flagged };
}

module.exports = {
  scoreCandidate,
  checkBias,
  BIAS_KEYWORDS,
  SCORING_SYSTEM_PROMPT
};
