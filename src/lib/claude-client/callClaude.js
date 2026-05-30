/**
 * 공통 Claude API 호출 함수
 * 01_ai_strategy.md §1.1 의 표준 패턴을 그대로 구현한다.
 *
 * 모든 AI 모듈(채용·성과·이직·온보딩)이 이 함수를 통해서만 Claude 를 호출한다.
 *
 * - 모델 기본값: claude-opus-4-7 (모든 모듈 공통)
 * - 응답은 STANDARD_RESPONSE_INSTRUCTION 에 따라 5필드 JSON 으로 통일
 * - JSON 파싱 실패 시 1회 자동 재시도
 */

'use strict';

let Anthropic;
try {
  // 런타임에 SDK 가 설치돼 있어야 호출이 동작한다.
  // 채용 모듈 단위 테스트에서는 require 시점 폭발을 피하기 위해 try/catch.
  Anthropic = require('@anthropic-ai/sdk');
} catch (_e) {
  Anthropic = null;
}

const DEFAULT_MODEL = 'claude-opus-4-7';

const STANDARD_RESPONSE_INSTRUCTION = `
반드시 아래 JSON 형식으로만 응답하라. 다른 텍스트나 마크다운 코드블록은 포함하지 마라.
{
  "recommendation": <문자열 또는 객체 - 모듈별 추천 내용>,
  "confidence": <0.0~1.0 사이 숫자 - 추천에 대한 신뢰도>,
  "reasoning": <문자열 - 추천 근거 요약>,
  "key_factors": [<영향을 준 핵심 요인 3~5개>],
  "caution": <문자열 또는 null - 담당자가 주의할 사항이 있을 때만>
}
근거가 부족하거나 데이터가 모호하면 confidence를 낮추고 caution에 그 이유를 명시하라.
사실에 근거하지 않은 추측은 하지 마라.
`;

let _client = null;
function getClient() {
  if (_client) return _client;
  if (!Anthropic) {
    throw new Error('@anthropic-ai/sdk 가 설치돼 있지 않다.');
  }
  _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return _client;
}

/** Claude 응답 텍스트에서 JSON 본문만 안전하게 파싱한다. */
function safeParseJsonOnce(text) {
  if (typeof text !== 'string') return null;
  // 코드블록이 섞여 들어왔을 때 가장 바깥 { ... } 만 추출
  const trimmed = text.trim();
  try { return JSON.parse(trimmed); } catch (_e) { /* fallthrough */ }
  const first = trimmed.indexOf('{');
  const last  = trimmed.lastIndexOf('}');
  if (first === -1 || last === -1 || last <= first) return null;
  try {
    return JSON.parse(trimmed.slice(first, last + 1));
  } catch (_e) {
    return null;
  }
}

/**
 * Claude 표준 호출.
 * @param {string} systemPrompt
 * @param {string} userContent
 * @param {object} [options]
 * @returns {Promise<{ parsed: object, raw: string, metadata: object }>}
 */
async function callClaude(systemPrompt, userContent, options = {}) {
  const startedAt   = Date.now();
  const model       = options.model       || DEFAULT_MODEL;
  const maxTokens   = options.maxTokens   || 2000;
  const temperature = options.temperature ?? 0.2;

  const client = getClient();

  const request = {
    model,
    max_tokens: maxTokens,
    temperature,
    system: systemPrompt + '\n\n' + STANDARD_RESPONSE_INSTRUCTION,
    messages: [{ role: 'user', content: userContent }]
  };

  let response = await client.messages.create(request);
  let raw = response.content?.[0]?.text ?? '';
  let parsed = safeParseJsonOnce(raw);

  // 1회 자동 재시도 (JSON 강제 재강조)
  if (!parsed) {
    const retryRequest = {
      ...request,
      system: request.system + '\n반드시 위 JSON 구조 그대로만, 다른 텍스트 없이 응답하라.'
    };
    response = await client.messages.create(retryRequest);
    raw = response.content?.[0]?.text ?? '';
    parsed = safeParseJsonOnce(raw);
    if (!parsed) {
      const err = new Error('Claude 응답 JSON 파싱 실패 (재시도 후)');
      err.code = 'CLAUDE_PARSE_FAILED';
      err.raw = raw;
      throw err;
    }
  }

  const metadata = {
    model,
    module:        options.module,
    input_tokens:  response.usage?.input_tokens,
    output_tokens: response.usage?.output_tokens,
    latency_ms:    Date.now() - startedAt,
    stop_reason:   response.stop_reason
  };

  return { parsed, raw, metadata };
}

module.exports = {
  callClaude,
  STANDARD_RESPONSE_INSTRUCTION,
  DEFAULT_MODEL
};
