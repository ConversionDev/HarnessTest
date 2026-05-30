/**
 * qaResponder.js
 *
 * 신입 직원 Q&A 챗봇. RAG 패턴으로 회사 정책·프로세스 문서 기반 응답.
 *
 * 처리 절차:
 *   1) 질문이 민감 카테고리(급여·평가·인사기밀)에 해당하면 즉시 차단.
 *   2) 지식베이스에서 관련 문서 검색 (간이 키워드 매칭).
 *   3) Claude API 호출. 문서에 답이 없거나 confidence < 0.6 이면 "HR 확인" 응답.
 *   4) 모든 Q&A 를 onboarding_qa_logs 에 기록.
 *
 * 응답 구조 (Claude 표준 — 01_ai_strategy.md §2):
 *   { recommendation: { answer, sources[] }, confidence, reasoning, key_factors, caution }
 */

'use strict';

const { callClaude } = require('../../../../packages/claude-client/src/callClaude');

/** 인사 민감 정보 — AI가 답변하지 않음. */
const SENSITIVE_PATTERNS = [
  /연봉|급여|월급|보너스|성과급|인센티브/,
  /인사평가|평가\s*등급|평가\s*결과|승진\s*심사/,
  /타\s*직원|동료\s*개인\s*정보|다른\s*사람.*연봉|다른\s*사람.*평가/,
  /징계|해고|권고\s*사직/
];

const HR_ESCALATION_MESSAGE =
  '이 질문은 HR 담당자에게 직접 확인하시기 바랍니다. 채팅 우측 상단의 "HR 문의" 버튼으로 요청을 보내실 수 있습니다.';

const QA_SYSTEM_PROMPT = `
당신은 회사 온보딩 AI 어시스턴트다.
제공된 회사 정책·프로세스 문서를 기반으로만 신입 직원의 질문에 답한다.

[규칙]
1. 문서에 명확한 답이 있으면 해당 부분을 정확히 인용해 답한다. 출처(문서 제목)를 함께 표시한다.
2. 문서에 답이 없거나 해석이 모호하면, recommendation.answer 는 "${HR_ESCALATION_MESSAGE}" 로 응답하고 confidence < 0.6 으로 설정한다.
3. 급여·평가·징계 등 민감한 인사 정보는 답변하지 않는다.
4. 외부 추측, 일반 상식 기반의 추정은 금지한다. 회사 문서에 근거가 있어야 한다.
5. 답변은 친절하고 명확하게, 3~5문장 이내로.

[recommendation 필드 구조]
{
  "answer":  "답변 본문",
  "sources": [{ "title": "문서 제목", "section": "관련 절", "url": "..." }],
  "needs_human": false
}

needs_human=true 일 때는 answer 가 HR 에스컬레이션 메시지여야 하고, confidence < 0.6 이어야 한다.

[참조 문서]
{knowledge_base_content}
`;

/**
 * 민감 질문 여부 확인.
 * @param {string} question
 * @returns {boolean}
 */
function isSensitiveQuestion(question) {
  const normalized = String(question || '').replace(/\s+/g, ' ');
  return SENSITIVE_PATTERNS.some(re => re.test(normalized));
}

/**
 * 지식베이스에서 질문 관련 문서를 검색 (간이 키워드 매칭).
 * 실제 환경에서는 벡터 검색·BM25 등으로 대체.
 *
 * @param {object[]} knowledgeBase [{ id, title, section, url, content, tags[] }]
 * @param {string}   question
 * @param {number}   [topK=3]
 * @returns {object[]}
 */
function retrieveRelevantDocs(knowledgeBase, question, topK = 3) {
  if (!Array.isArray(knowledgeBase) || knowledgeBase.length === 0) return [];
  const tokens = String(question)
    .toLowerCase()
    .split(/[\s,.?!]+/)
    .filter(t => t.length >= 2);

  const scored = knowledgeBase.map(doc => {
    const haystack = `${doc.title || ''} ${doc.section || ''} ${doc.content || ''} ${(doc.tags || []).join(' ')}`.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (haystack.includes(tok)) score += 1;
    }
    return { doc, score };
  });

  return scored
    .filter(s => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map(s => s.doc);
}

/**
 * 민감 질문에 대한 표준 차단 응답을 만든다.
 */
function buildBlockedResponse(reason) {
  return {
    recommendation: {
      answer:       HR_ESCALATION_MESSAGE,
      sources:      [],
      needs_human:  true
    },
    confidence:  0.0,
    reasoning:   `민감한 인사 정보(${reason}) 카테고리로 분류되어 AI 응답이 차단됨.`,
    key_factors: ['sensitive_category_blocked'],
    caution:     '민감 인사 정보 — HR 담당자로 자동 포워딩 권장.',
    blocked:     true,
    escalated:   true
  };
}

/**
 * 지식베이스에 관련 문서가 없을 때의 표준 응답.
 */
function buildNoKnowledgeResponse() {
  return {
    recommendation: {
      answer:       HR_ESCALATION_MESSAGE,
      sources:      [],
      needs_human:  true
    },
    confidence:  0.30,
    reasoning:   '지식베이스에서 관련 문서를 찾지 못함.',
    key_factors: ['no_matching_documents'],
    caution:     '지식베이스 확장이 필요할 수 있음 (자주 발생 시 HR이 문서 보강 필요).',
    escalated:   true
  };
}

/**
 * 신입 직원 질문에 응답.
 *
 * @param {object}   args
 * @param {string}   args.question         질문 본문
 * @param {object[]} args.knowledgeBase    [{ id, title, section, url, content, tags[] }]
 * @param {string}   [args.language='ko']
 * @returns {Promise<{
 *   recommendation: { answer, sources, needs_human },
 *   confidence: number,
 *   reasoning: string,
 *   key_factors: string[],
 *   caution: string|null,
 *   metadata?: object,
 *   blocked?: boolean,
 *   escalated?: boolean
 * }>}
 */
async function answerOnboardingQuestion({ question, knowledgeBase = [], language = 'ko' }) {
  // 1) 민감 질문 차단
  if (isSensitiveQuestion(question)) {
    return buildBlockedResponse('compensation_or_evaluation');
  }

  // 2) 관련 문서 검색
  const relevantDocs = retrieveRelevantDocs(knowledgeBase, question, 3);
  if (relevantDocs.length === 0) {
    return buildNoKnowledgeResponse();
  }

  // 3) Claude 호출
  const kbContent = relevantDocs.map((d, idx) => {
    return `[문서 ${idx + 1}] ${d.title}${d.section ? ' / ' + d.section : ''}\n${d.content}\n출처 URL: ${d.url || 'N/A'}`;
  }).join('\n\n---\n\n');

  const systemPrompt = QA_SYSTEM_PROMPT.replace('{knowledge_base_content}', kbContent);
  const userContent  = JSON.stringify({ question, language });

  try {
    const { parsed, metadata } = await callClaude(systemPrompt, userContent, {
      module:      'ONBOARDING',
      maxTokens:   1500,
      temperature: 0.1
    });

    if (!parsed?.recommendation?.answer) {
      throw new Error('Invalid QA response');
    }

    const confidence = parsed.confidence ?? 0.5;
    // 낮은 confidence 또는 needs_human=true 이면 에스컬레이션
    const escalated  = confidence < 0.6 || parsed.recommendation.needs_human === true;

    return {
      recommendation: parsed.recommendation,
      confidence,
      reasoning:   parsed.reasoning   ?? '',
      key_factors: parsed.key_factors ?? [],
      caution:     parsed.caution     ?? null,
      metadata,
      escalated
    };
  } catch (err) {
    return {
      recommendation: {
        answer:      HR_ESCALATION_MESSAGE,
        sources:     [],
        needs_human: true
      },
      confidence:  0.0,
      reasoning:   `AI 호출 실패: ${err.message || err}`,
      key_factors: ['ai_call_failed'],
      caution:     'AI 응답에 실패하여 HR 에스컬레이션으로 자동 처리됨.',
      escalated:   true
    };
  }
}

module.exports = {
  answerOnboardingQuestion,
  retrieveRelevantDocs,
  isSensitiveQuestion,
  buildBlockedResponse,
  buildNoKnowledgeResponse,
  SENSITIVE_PATTERNS,
  HR_ESCALATION_MESSAGE,
  QA_SYSTEM_PROMPT
};
