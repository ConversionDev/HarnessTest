/**
 * src/modules/performance/services/evaluationDrafter.js
 *
 * 평가 초안 및 등급 추천 서비스 — Claude API 호출.
 *
 * 핵심 동작:
 *   - 정량 데이터(KPI 가중평균 달성률, 정규화 점수, 출결, 프로젝트 기여도)와
 *     정성 데이터(피드백 요약, 자기평가)를 통합하여 S/A/B/C(/D) 등급 추천
 *   - 이전 기간 대비 성장도를 분석에 명시적으로 반영
 *   - 01_ai_strategy.md 의 표준 5-필드 JSON 구조 준수
 *   - recommendation 객체 = { grade, draft_comment, strengths, development_areas, growth_vs_previous }
 *
 * 일관성 원칙: 동일 KPI 달성률·정규화 점수의 직원이 다른 등급을 받지 않도록
 * 시스템 프롬프트에 명시적 기준을 제시한다.
 */

'use strict';

// const { callClaude } = require('@hr-ai/claude-client');
const { callClaude } = require('../../../shared/claudeClient');

const SYSTEM_PROMPT = `
당신은 성과평가 초안 작성 AI 어시스턴트다.
정량(KPI 달성률, 프로젝트 기여, 출결)과 정성(동료 피드백 요약, 자기평가) 데이터를
종합하여 평가 초안과 등급 추천을 생성한다.

[원칙]
1. 정량 데이터를 우선한다. 정량과 정성이 충돌하면 정량 기준 등급을 채택하고
   불일치 사유를 caution 에 명시한다.
2. 동일 normalized_score 의 직원은 동일 등급을 받도록 아래 기준을 일관되게 적용한다:
   - normalized_score >= 1.20  → 'S'   (월등히 초과 달성)
   - 1.05 <= normalized_score < 1.20 → 'A'  (초과 달성)
   - 0.90 <= normalized_score < 1.05 → 'B'  (목표 달성)
   - 0.70 <= normalized_score < 0.90 → 'C'  (일부 미달)
   - normalized_score < 0.70  → 'D'   (현저 미달)
   * normalized_score 는 부서·직급 난이도를 보정한 상대값이다. raw KPI 가 아닌 정규화 점수를 사용하라.
   * 정성 데이터(피드백·자기평가)는 ±1단계 범위 내에서만 조정 근거로 사용한다.
3. 평가문(draft_comment)은 구체적 행동 사례 중심으로 작성한다.
   - 단순 "좋음", "노력 필요" 금지. 어떤 KPI/프로젝트에서 어떤 결과를 냈는지 명시.
4. 차별적 표현(외모, 나이, 성별, 출신지)은 절대 사용하지 않는다.
5. 이전 기간 대비 성장도를 growth_vs_previous 에 분석한다.
   - 이전 등급/KPI 가 없으면 "신규 평가 대상" 으로 표시한다.
6. 최종 결정은 평가자가 한다. 너는 추천만 제공한다.

[입력]
- employee: { id, name(분석엔 사용하되 출력엔 익명화), department_id, job_grade_id, hire_date }
- kpi: { records[], overall_rate, count }
- normalized_score: 부서·직급 보정 점수 (0~1.5)
- project_contributions: [{ project_id, project_name, role, contribution_pct, project_status }]
- peer_feedback_summary: { strengths[], improvements[], collaboration, summary, consensus_level }
- self_assessment: 자기평가 텍스트 또는 null
- attendance_rate: 출결률 (0~1)
- previous_grade: 'S'|'A'|'B'|'C'|'D'|null
- previous_kpi: { overall_rate, period_year, period_type } 또는 null

[recommendation 필드 구조]
{
  "grade": "S" | "A" | "B" | "C" | "D",
  "draft_comment": "평가 초안 전문 (3-5문장, 구체적 사례 포함)",
  "strengths": ["강점 2-3가지"],
  "development_areas": ["개선/성장 영역 2-3가지"],
  "growth_vs_previous": "이전 기간 대비 성장/하락 분석 (1-2문장, 데이터 비교 포함)",
  "key_metrics": {
    "normalized_score": 숫자,
    "kpi_overall_rate": 숫자,
    "attendance_rate": 숫자
  }
}
`;

/**
 * 평가 초안 생성.
 *
 * @param {object} payload - dataAggregator + scoreNormalizer + feedbackSummarizer 결과를 통합한 입력
 * @returns {Promise<{ parsed: ClaudeStandardResponse, raw: string, metadata: object }>}
 */
async function generateDraft(payload) {
  const userContent = JSON.stringify(buildPromptPayload(payload), null, 2);

  const result = await callClaude(SYSTEM_PROMPT, userContent, {
    module: 'PERFORMANCE',
    temperature: 0.2,    // 일관성 우선
    maxTokens: 2000
  });

  // 응답 검증 — grade 가 허용된 enum 인지 확인 (안전장치)
  const grade = result?.parsed?.recommendation?.grade;
  const validGrades = ['S', 'A', 'B', 'C', 'D'];
  if (grade && !validGrades.includes(grade)) {
    // 잘못된 등급은 confidence 강제 강등
    result.parsed.confidence = Math.min(result.parsed.confidence || 0, 0.5);
    result.parsed.caution = `AI 응답 등급(${grade}) 이 표준 enum 을 벗어남. 수동 검토 필요. ${result.parsed.caution || ''}`;
  }

  return result;
}

function buildPromptPayload({
  employee,
  kpi,
  normalized_score,
  project_contributions,
  peer_feedback_summary,
  self_assessment,
  attendance_rate,
  previous_grade,
  previous_kpi
}) {
  return {
    employee: {
      // 평가 일관성 확보를 위해 식별가능한 이름은 제외
      department_id: employee.department_id,
      job_grade_id: employee.job_grade_id,
      hire_date: employee.hire_date,
      tenure_days: daysBetween(employee.hire_date, new Date())
    },
    kpi: {
      overall_rate: kpi.overall_rate,
      count: kpi.count,
      records: kpi.records
    },
    normalized_score,
    project_contributions: project_contributions || [],
    peer_feedback_summary: peer_feedback_summary || null,
    self_assessment: self_assessment || null,
    attendance_rate: attendance_rate ?? null,
    previous_grade: previous_grade || null,
    previous_kpi: previous_kpi || null
  };
}

function daysBetween(from, to) {
  if (!from) return null;
  const a = new Date(from);
  const b = new Date(to);
  return Math.floor((b - a) / 86400000);
}

module.exports = {
  generateDraft,
  _internal: { SYSTEM_PROMPT, buildPromptPayload }
};
