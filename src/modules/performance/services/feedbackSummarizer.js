/**
 * src/modules/performance/services/feedbackSummarizer.js
 *
 * 동료 피드백 요약 서비스 — Claude API 로 여러 피드백을 통합 분석한다.
 *
 * 핵심 원칙:
 *   - 특정 동료의 의견이 지나치게 부각되지 않도록 시스템 프롬프트에 편중 방지 지시 포함
 *   - reviewer_id 를 직접 노출하지 않고 anonymized_id 만 사용 (PII 보호)
 *   - 01_ai_strategy.md 의 표준 5-필드 JSON 구조 준수
 *       (recommendation, confidence, reasoning, key_factors, caution)
 *   - 본 모듈에서 recommendation 은 { strengths, improvements, collaboration, summary } 구조
 */

'use strict';

// const { callClaude } = require('@hr-ai/claude-client');
const { callClaude } = require('../../../shared/claudeClient');

const SYSTEM_PROMPT = `
당신은 동료 피드백 분석 AI 어시스턴트다.
여러 동료가 작성한 익명화된 피드백 텍스트를 입력받아, 반복되는 패턴을 분석해
대상 직원의 강점과 개선점을 요약한다.

[원칙]
1. 특정 동료의 의견이 지나치게 부각되지 않도록 전체 응답자의 패턴 기반으로 분석한다.
   - 한 명만 언급한 내용은 "단일 의견"으로 표시하고 비중을 낮춘다.
   - 3명 이상이 유사하게 언급한 패턴을 핵심 강점/개선점으로 채택한다.
2. 차별적 표현(외모, 나이, 성별, 출신지 등)은 출력에서 제외한다.
3. 익명성을 유지한다 — 응답에 reviewer 식별 정보를 포함하지 않는다.
4. 응답자가 5명 미만이면 confidence 를 0.75 이하로 낮춘다.
5. 모순되는 피드백(예: 한쪽은 적극적, 다른쪽은 소극적)은 caution 에 명시한다.

[입력]
- target_employee_id: 평가 대상 직원 ID (분석에만 사용, 출력에 포함 금지)
- feedback_items: [{ reviewer_role: '상사'|'동료'|'부하', anonymized_id: 'P-xxxx', text }]

[recommendation 필드 구조]
{
  "strengths":     ["반복적으로 언급된 강점 3가지"],
  "improvements":  ["반복적으로 언급된 개선점 3가지"],
  "collaboration": "협업 능력 종합 평가 (1-2문장)",
  "summary":       "전체 피드백 요약 (2-3문장)",
  "consensus_level": "HIGH" | "MEDIUM" | "LOW"
}
consensus_level 은 응답자 간 의견 일치도를 의미한다.
`;

/**
 * 동료 피드백 요약 메인 함수.
 *
 * @param {Array<{reviewer_role: string, anonymized_id: string, text: string}>} feedbackItems
 * @param {object} [options]
 * @param {number} [options.employeeId]  (로깅용; 프롬프트엔 전달되나 출력엔 미포함)
 * @returns {Promise<{ parsed: ClaudeStandardResponse, raw: string, metadata: object }>}
 */
async function summarize(feedbackItems, options = {}) {
  // 입력 정규화 — anonymized_id 가 없으면 인덱스 기반 익명 ID 부여
  const normalized = (feedbackItems || []).map((f, i) => ({
    reviewer_role: f.reviewer_role || 'PEER',
    anonymized_id: f.anonymized_id || `P-${String(i + 1).padStart(4, '0')}`,
    text: f.text
  }));

  // 피드백이 0건이면 Claude 호출 없이 빈 응답 반환
  if (!normalized.length) {
    return {
      parsed: {
        recommendation: {
          strengths: [],
          improvements: [],
          collaboration: '동료 피드백이 없어 평가 불가',
          summary: '동료 피드백이 제출되지 않아 분석할 데이터가 없습니다.',
          consensus_level: 'LOW'
        },
        confidence: 0.3,
        reasoning: '피드백 응답자 0명',
        key_factors: ['피드백 데이터 부재'],
        caution: '동료 피드백을 수집한 뒤 다시 분석하세요.'
      },
      raw: null,
      metadata: { skipped: true, reason: 'no_feedback' }
    };
  }

  const userContent = JSON.stringify(
    {
      target_employee_id: options.employeeId,
      respondent_count: normalized.length,
      role_distribution: countByRole(normalized),
      feedback_items: normalized
    },
    null,
    2
  );

  const result = await callClaude(SYSTEM_PROMPT, userContent, {
    module: 'PERFORMANCE',
    temperature: 0.2,
    maxTokens: 1500
  });

  return result;
}

function countByRole(items) {
  return items.reduce((acc, f) => {
    acc[f.reviewer_role] = (acc[f.reviewer_role] || 0) + 1;
    return acc;
  }, {});
}

module.exports = {
  summarize,
  // 테스트 노출
  _internal: { SYSTEM_PROMPT, countByRole }
};
