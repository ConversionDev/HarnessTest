/**
 * curriculumGenerator.js
 *
 * Claude API로 신입 직원 개인화 온보딩 커리큘럼을 생성한다.
 *
 * 입력:
 *   - 직무·부서·경력 수준 (job_profile)
 *   - 사전 역량 평가 (skill_assessment)
 *   - 사내 자원 카탈로그 (선택)
 *
 * 출력 (Claude 표준 응답 구조 — 01_ai_strategy.md §2):
 *   {
 *     recommendation: {
 *       curriculum: [{ week, title, modules:[...], goals }],
 *       estimated_weeks: number,
 *       key_contacts: string[],
 *       "30_60_90_goals": { day30, day60, day90 }
 *     },
 *     confidence, reasoning, key_factors, caution
 *   }
 *
 * 실패 시 fallback: 표준 온보딩 템플릿 반환 (4주 기본 커리큘럼).
 */

'use strict';

const { callClaude } = require('../../../../packages/claude-client/src/callClaude');

const SYSTEM_PROMPT = `
당신은 신입 직원 온보딩 커리큘럼을 설계하는 AI 어시스턴트다.
직무·부서·경력 수준·사전 역량을 분석해 개인화된 학습 경로를 만든다.

[원칙]
1. 회사 공식 자원(사내 LMS, 위키, 정책 문서) 우선 추천.
2. 외부 학습 자원은 명확히 "[EXTERNAL]" 태그로 구분.
3. 경력 수준에 따라 밀도 조절:
   - 신입(0~2년): 8~12주, 기초 학습 + 멘토링 비중 ↑
   - 경력(3~7년): 4~6주, 회사 컨텍스트·프로세스 중심
   - 시니어(8년+): 2~4주, 의사결정·조직 네트워크 중심
4. 30/60/90일 마일스톤 목표 필수.
5. 사전 역량 평가에서 이미 보유한 스킬은 학습 모듈에서 제외 (시간 낭비 방지).
6. 부족 역량은 우선순위가 높은 학습 모듈로 배치.
7. 외국인 직원(language != 'ko') 인 경우 영어 자원 우선.

[recommendation 필드 구조]
{
  "curriculum": [
    {
      "week": 1,
      "title": "오리엔테이션 및 회사 이해",
      "modules": [
        {
          "name": "회사 미션·비전 워크숍",
          "type": "LECTURE" | "TASK" | "MEETING" | "READING" | "PRACTICE",
          "duration_hours": 2,
          "resource_url": "https://wiki.company/...",
          "completion_check": "워크숍 참여 + 요약 제출",
          "is_external": false
        }
      ],
      "goals": ["회사 비즈니스 모델 이해", "팀 구성원과 인사"]
    }
  ],
  "estimated_weeks": 8,
  "key_contacts": ["멘토", "HR Buddy", "직속 매니저", "팀 시니어 엔지니어"],
  "30_60_90_goals": {
    "day30": "팀 워크플로우 이해, 첫 마이크로 태스크 완료",
    "day60": "독립적으로 중간 규모 태스크 수행",
    "day90": "정기 스프린트에 정상 멤버로 기여"
  }
}
`;

/** 신입 / 경력 / 시니어 분류 (커리큘럼 길이 결정용). */
function categorizeExperience(years) {
  if (years == null) return 'JUNIOR';
  if (years < 3)  return 'JUNIOR';
  if (years < 8)  return 'MID';
  return 'SENIOR';
}

/**
 * 표준 fallback 커리큘럼 (Claude 호출 실패 시).
 * AI 추천 객체 형태를 유지하되, confidence 를 매우 낮게 설정.
 */
function buildFallbackCurriculum(input) {
  const category = categorizeExperience(input.experience_years);
  const weeks = category === 'JUNIOR' ? 8 : category === 'MID' ? 4 : 2;

  return {
    recommendation: {
      curriculum: [
        {
          week: 1,
          title: '오리엔테이션 및 회사 이해',
          modules: [
            { name: '회사 소개 / 미션·비전', type: 'LECTURE',  duration_hours: 2, completion_check: '오리엔테이션 참석', is_external: false },
            { name: '인사·복지 정책 숙지',   type: 'READING',  duration_hours: 1, completion_check: '확인 서명',         is_external: false },
            { name: '팀 인사 미팅',           type: 'MEETING',  duration_hours: 1, completion_check: '미팅 완료',         is_external: false }
          ],
          goals: ['회사 비즈니스 모델 이해', '팀 구성원 인지']
        },
        {
          week: 2,
          title: '직무 도구·환경 셋업',
          modules: [
            { name: '개발 환경 / 업무 도구 셋업', type: 'PRACTICE', duration_hours: 4, completion_check: '셋업 체크리스트', is_external: false },
            { name: '담당 업무 문서 학습',         type: 'READING',  duration_hours: 3, completion_check: '요약 노트 제출', is_external: false }
          ],
          goals: ['개인 환경 준비 완료']
        }
      ],
      estimated_weeks: weeks,
      key_contacts: ['직속 매니저', 'HR Buddy', '멘토'],
      '30_60_90_goals': {
        day30: '회사·팀 이해, 첫 마이크로 태스크 완료',
        day60: '중간 규모 업무 독립 수행',
        day90: '정규 멤버로 정상 기여'
      }
    },
    confidence: 0.50,
    reasoning: 'AI 생성 실패로 표준 템플릿 적용. 경력 수준에 따라 주차만 조정.',
    key_factors: ['fallback_template', `experience_category=${category}`],
    caution: 'AI 개인화 실패로 표준 커리큘럼이 적용되었습니다. HR이 직접 검토·보강이 필요합니다.'
  };
}

/**
 * @param {object} input
 * @param {string} input.job_title
 * @param {string} input.department
 * @param {number} [input.experience_years]
 * @param {string[]} [input.required_skills]
 * @param {object} [input.skill_assessment]   { skill: level(0-5) }
 * @param {object[]} [input.internal_resources] [{ name, type, url }]
 * @param {string} [input.language='ko']
 * @returns {Promise<{ recommendation: object, confidence: number, reasoning: string, key_factors: string[], caution: string|null, metadata: object, fallback?: boolean }>}
 */
async function generateCurriculum(input) {
  const userContent = JSON.stringify({
    job_title:         input.job_title,
    department:        input.department,
    experience_years:  input.experience_years ?? null,
    experience_level:  categorizeExperience(input.experience_years),
    required_skills:   input.required_skills    ?? [],
    skill_assessment:  input.skill_assessment   ?? {},
    internal_resources: input.internal_resources ?? [],
    language:          input.language || 'ko'
  }, null, 2);

  try {
    const { parsed, metadata } = await callClaude(SYSTEM_PROMPT, userContent, {
      module:      'ONBOARDING',
      maxTokens:   3000,
      temperature: 0.3
    });

    // 유효성 최소 검증
    if (!parsed || !parsed.recommendation || !Array.isArray(parsed.recommendation.curriculum)) {
      throw new Error('Invalid AI response shape');
    }

    return {
      recommendation: parsed.recommendation,
      confidence:     parsed.confidence ?? 0.7,
      reasoning:      parsed.reasoning  ?? '',
      key_factors:    parsed.key_factors ?? [],
      caution:        parsed.caution    ?? null,
      metadata
    };
  } catch (err) {
    const fb = buildFallbackCurriculum(input);
    return {
      ...fb,
      metadata: { error: String(err.message || err), module: 'ONBOARDING' },
      fallback: true
    };
  }
}

module.exports = {
  generateCurriculum,
  buildFallbackCurriculum,
  categorizeExperience,
  SYSTEM_PROMPT
};
