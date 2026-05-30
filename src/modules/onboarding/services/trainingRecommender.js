/**
 * trainingRecommender.js
 *
 * 직원의 성과 데이터·역량 평가·직무 요구사항을 입력으로
 * 개인별 교육 과정 우선순위 추천 (Claude API).
 *
 * 응답 구조 (Claude 표준):
 *   {
 *     recommendation: {
 *       gap_analysis: "...",
 *       recommended_courses: [
 *         { course_name, priority, reason, expected_outcome, duration_hours, resource_url }
 *       ]
 *     },
 *     confidence, reasoning, key_factors, caution
 *   }
 */

'use strict';

const { callClaude } = require('../../../../packages/claude-client/src/callClaude');

const SYSTEM_PROMPT = `
당신은 임직원 교육 추천 AI 어시스턴트다.
직원의 역량 평가, 최근 성과 데이터, 직무 요구사항을 분석해
가장 효과가 큰 교육 과정을 우선순위와 함께 추천한다.

[원칙]
1. "역량 갭" 분석: 직무 요구 역량 vs 현재 역량 의 차이를 명확히 식별.
2. 갭이 가장 크고 업무 영향이 큰 영역을 "높음" 우선순위로.
3. 사내 카탈로그에 있는 과정을 우선 추천. 외부 과정은 "[EXTERNAL]" 명시.
4. 성과가 이미 우수한 영역은 심화·리더십 과정 위주.
5. 추천은 최대 5개. 너무 많으면 우선순위가 의미를 잃는다.
6. 개인 평가·민감 정보(연봉 등)는 추천 근거로 사용하지 않는다.

[recommendation 필드 구조]
{
  "gap_analysis": "직무 요구역량 대비 현재 역량의 핵심 갭을 2-3문장으로 요약",
  "recommended_courses": [
    {
      "course_name": "고급 React 패턴",
      "priority":    "높음" | "중간" | "낮음",
      "reason":      "추천 이유 (역량 갭과 연결)",
      "expected_outcome": "수강 후 기대 효과",
      "duration_hours":   12,
      "resource_url":     "https://lms.company/...",
      "is_external":      false
    }
  ]
}
`;

/**
 * @param {object} input
 * @param {object} input.employee            { id, name?, department, job_title, job_grade, experience_years }
 * @param {object} input.skill_assessment    { skill: level(0-5) }
 * @param {object} input.required_skills     { skill: required_level(0-5) }
 * @param {object} [input.performance_summary] { recent_grade, kpi_achievement_rate, strengths, development_areas }
 * @param {object[]} [input.course_catalog]  사내/외 과정 카탈로그
 * @returns {Promise<{ recommendation: object, confidence: number, reasoning: string, key_factors: string[], caution: string|null, metadata: object }>}
 */
async function recommendTraining(input) {
  const userContent = JSON.stringify({
    employee: {
      department:       input.employee?.department,
      job_title:        input.employee?.job_title,
      job_grade:        input.employee?.job_grade,
      experience_years: input.employee?.experience_years
    },
    skill_assessment:    input.skill_assessment   ?? {},
    required_skills:     input.required_skills    ?? {},
    performance_summary: input.performance_summary ?? null,
    course_catalog:      input.course_catalog     ?? []
  }, null, 2);

  try {
    const { parsed, metadata } = await callClaude(SYSTEM_PROMPT, userContent, {
      module:      'ONBOARDING',
      maxTokens:   2000,
      temperature: 0.3
    });

    if (!parsed?.recommendation?.recommended_courses) {
      throw new Error('Invalid training recommendation response');
    }

    return {
      recommendation: parsed.recommendation,
      confidence:     parsed.confidence  ?? 0.7,
      reasoning:      parsed.reasoning   ?? '',
      key_factors:    parsed.key_factors ?? [],
      caution:        parsed.caution     ?? null,
      metadata
    };
  } catch (err) {
    // 폴백: 입력 기반 단순 갭 분석
    const gaps = computeSimpleGaps(input.skill_assessment, input.required_skills);
    return {
      recommendation: {
        gap_analysis:        `자동 폴백 분석: ${gaps.length}개의 역량 갭이 식별됨.`,
        recommended_courses: gaps.slice(0, 5).map(g => ({
          course_name:      `${g.skill} 기초/심화 과정`,
          priority:         g.delta >= 2 ? '높음' : g.delta >= 1 ? '중간' : '낮음',
          reason:           `요구 수준 ${g.required} 대비 현재 수준 ${g.current} (갭 ${g.delta})`,
          expected_outcome: `${g.skill} 직무 수행 가능 수준 도달`,
          duration_hours:   g.delta * 8,
          resource_url:     null,
          is_external:      false
        }))
      },
      confidence:  0.45,
      reasoning:   'AI 호출 실패로 단순 갭 계산 폴백.',
      key_factors: ['fallback_gap_calculation'],
      caution:     'AI 추천 실패. 단순 갭 기반 추천이므로 HR 직접 검토 필요.',
      metadata:    { error: String(err.message || err), module: 'ONBOARDING' },
      fallback:    true
    };
  }
}

/** 폴백용 — 단순 갭 계산. */
function computeSimpleGaps(skillAssessment = {}, requiredSkills = {}) {
  const gaps = [];
  for (const [skill, required] of Object.entries(requiredSkills)) {
    const current = Number(skillAssessment[skill] ?? 0);
    const delta   = Number(required) - current;
    if (delta > 0) gaps.push({ skill, required: Number(required), current, delta });
  }
  return gaps.sort((a, b) => b.delta - a.delta);
}

module.exports = {
  recommendTraining,
  computeSimpleGaps,
  SYSTEM_PROMPT
};
