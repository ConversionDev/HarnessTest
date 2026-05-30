# 01. 모듈별 Claude API 활용 전략

모든 AI 모듈은 동일한 호출 패턴, 응답 구조, 신뢰도 정책을 따른다. 차이는 모듈별 시스템 프롬프트와 입력 구성에만 있다.

---

## 1. 공통 `callClaude()` 함수 패턴

### 1.1 표준 호출 함수
```javascript
// packages/claude-client/src/callClaude.js
const Anthropic = require('@anthropic-ai/sdk');

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY
});

const DEFAULT_MODEL = 'claude-opus-4-7';

/**
 * 모든 AI 모듈이 공유하는 표준 Claude 호출 함수.
 * @param {string} systemPrompt - 모듈별 역할 정의 프롬프트
 * @param {string} userContent  - 분석 대상 데이터 (JSON 문자열 권장)
 * @param {object} [options]
 * @param {number} [options.maxTokens=2000]
 * @param {number} [options.temperature=0.2]   - 추천은 일관성 우선
 * @param {string} [options.module]            - 'RECRUITMENT' | 'PERFORMANCE' | 'RETENTION' | 'ONBOARDING'
 * @returns {Promise<{ parsed: object, raw: string, metadata: object }>}
 */
async function callClaude(systemPrompt, userContent, options = {}) {
  const startedAt = Date.now();
  const model     = options.model       || DEFAULT_MODEL;
  const maxTokens = options.maxTokens   || 2000;
  const temperature = options.temperature ?? 0.2;

  const response = await anthropic.messages.create({
    model,
    max_tokens: maxTokens,
    temperature,
    system: systemPrompt + '\n\n' + STANDARD_RESPONSE_INSTRUCTION,
    messages: [{ role: 'user', content: userContent }]
  });

  const raw = response.content[0].text;
  const parsed = safeParseJson(raw);  // 실패 시 1회 자동 재시도 로직 포함

  const metadata = {
    model,
    module: options.module,
    input_tokens:  response.usage?.input_tokens,
    output_tokens: response.usage?.output_tokens,
    latency_ms:    Date.now() - startedAt,
    stop_reason:   response.stop_reason
  };

  return { parsed, raw, metadata };
}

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

module.exports = { callClaude };
```

### 1.2 호출 결과를 추천 테이블에 저장
```javascript
const { parsed, raw, metadata } = await callClaude(SYSTEM_PROMPT, payload, {
  module: 'RECRUITMENT'
});

await recommendationStore.create({
  module_type: 'RECRUITMENT',
  target_id: applicationId,
  recommendation_json: parsed,        // 표준 JSON 구조 그대로
  confidence_score: parsed.confidence,
  metadata,                            // 모델·토큰·지연시간 등
  status: 'PENDING'
});
```

---

## 2. 공통 AI 응답 JSON 구조

모든 모듈의 Claude 응답은 동일한 5개 필드를 갖는다.

```json
{
  "recommendation": "...",        // 모듈별 추천 내용 (문자열 또는 객체)
  "confidence": 0.85,              // 0.0 ~ 1.0
  "reasoning": "...",              // 사람이 읽는 근거 설명
  "key_factors": ["...", "..."],   // 핵심 영향 요인 3~5개
  "caution": "..."                 // 주의사항 또는 null
}
```

### 2.1 필드별 의미
| 필드 | 타입 | 설명 |
|------|------|------|
| `recommendation` | string \| object | 모듈별 핵심 추천. 채용은 합격/불합격+점수, 성과는 등급+평가문, 이직은 위험도+액션, 온보딩은 커리큘럼 객체 |
| `confidence` | number (0~1) | AI 자체 신뢰도. 0.7 미만이면 UI 경고 |
| `reasoning` | string | ApprovalCard 본문에 표시. 1-3문장 |
| `key_factors` | string[] | 결정에 영향을 준 요소. 편향성 점검·설명 가능성 확보 |
| `caution` | string \| null | "최근 6개월 데이터만 사용함", "특정 시그널 부재" 등 한계점 |

### 2.2 모듈별 `recommendation` 필드 상세 구조
```javascript
// 채용
recommendation = {
  decision: 'PASS' | 'HOLD' | 'FAIL',
  fit_score: 87.5,                   // 0~100
  matched_skills: ['React', 'Node.js'],
  missing_skills: ['Kubernetes']
}

// 성과평가
recommendation = {
  grade: 'A' | 'B' | 'C' | ...,
  draft_comment: '...',              // 평가문 초안
  strengths: ['...'],
  development_areas: ['...']
}

// 이직예측
recommendation = {
  risk_level: 'HIGH',
  risk_score: 0.82,
  recommended_actions: [
    { type: '1ON1', urgency: 'IMMEDIATE', note: '...' },
    { type: 'COMPENSATION_REVIEW', urgency: 'WEEK', note: '...' }
  ]
}

// 온보딩
recommendation = {
  curriculum: [
    { week: 1, title: '...', modules: [...] },
    ...
  ],
  estimated_weeks: 8
}
```

---

## 3. 모듈별 Claude 활용 방식

| 모듈 | Claude 역할 | 입력 데이터 | 출력 (recommendation) | 호출 빈도 | 시스템 프롬프트 핵심 |
|------|-------------|-------------|------------------------|-----------|---------------------|
| **채용** | 이력서 분석 + 적합도 스코어링 | 이력서 텍스트, JD, 요구 역량 리스트 | `decision` + `fit_score`(0-100) + 매칭/부족 스킬 | 지원서 접수 즉시 (실시간) | "객관적인 자격요건 충족도만 평가. 이름·나이·성별·출신지로 판단하지 말 것" |
| **성과평가** | 데이터 종합 + 평가 초안 작성 | KPI 달성률, 동료 피드백, 자기평가 | `grade` + `draft_comment` + 강점/개선점 | 평가 기간 시작 시 배치 | "정량 데이터를 우선으로, 평가문은 구체적 행동 사례 중심. 차별적 표현 금지" |
| **이직예측** | 행동 시그널 해석 + 리텐션 액션 추천 | 야근 추이, 휴가 패턴, 참여도 점수, 내부 공고 조회 | `risk_level` + `risk_score` + `recommended_actions` | 주 1회 배치 (전 직원) | "확정적 판단이 아닌 시그널 해석임을 명시. 단일 시그널로 결론짓지 말 것" |
| **온보딩** | 커리큘럼 생성 + Q&A 응답 | 직무 프로필, 역량 평가, 사내 자원 카탈로그 | `curriculum`(주차별 모듈 배열) + `estimated_weeks` | 입사 확정 시 1회 + Q&A 즉시 | "회사 공식 자원만 추천. 외부 학습 자원은 명확히 표시. 모르는 사내 정책은 'HR 확인 필요'로 답변" |

### 3.1 모듈별 시스템 프롬프트 예시 (채용)
```javascript
const RECRUITMENT_SYSTEM_PROMPT = `
당신은 채용 적합도 평가 AI 어시스턴트다.
이력서와 채용 공고(JD)를 비교해 직무 적합도를 평가한다.

[원칙]
1. 객관적 자격요건 충족도만 평가한다.
2. 이름, 나이, 성별, 출신지, 사진은 평가에 사용하지 않는다.
3. JD에 명시되지 않은 요건으로 감점하지 않는다.
4. 5년 미만 데이터는 비중을 낮춘다.
5. 최종 결정은 HR 담당자가 한다. 너는 추천만 제공한다.

[입력]
- jd: 채용 공고 본문
- required_skills: 필수 역량 리스트
- preferred_skills: 우대 역량 리스트
- resume: 이력서 텍스트

[recommendation 필드 구조]
{
  "decision": "PASS" | "HOLD" | "FAIL",
  "fit_score": 0~100 숫자,
  "matched_skills": [JD 요건 중 충족한 스킬],
  "missing_skills": [JD 요건 중 부족한 스킬]
}
`;
```

---

## 4. 신뢰도(confidence) 임계값 정책

### 4.1 임계값 기준
| confidence 구간 | UI 표시 | 처리 정책 |
|-----------------|---------|-----------|
| `>= 0.9` | 녹색 ●●●●● | "원클릭 승인" 버튼 강조 |
| `0.8 ~ 0.9` | 녹색 ●●●●○ | 표준 검토 |
| `0.7 ~ 0.8` | 노란색 ●●●○○ | 표준 검토 + 근거 펼침 권장 |
| `< 0.7` | **빨간색 ●●○○○** + 경고 배너 | "신중 검토 필요" 메시지 + `caution` 강조 표시 |
| `< 0.5` | 빨간색 + 추가 데이터 요청 가이드 | 자동 승인 불가, 2인 검토 권장 |

### 4.2 모듈별 임계값 적용
모듈의 민감도에 따라 추가 정책을 적용한다.

| 모듈 | 자동 승인 가능 confidence | 2인 검토 권장 confidence |
|------|----------------------------|---------------------------|
| 채용 | `>= 0.95` (PASS의 경우만, FAIL은 항상 사람 확인) | `< 0.75` |
| 성과평가 | 자동 승인 불가 (항상 사람 확인) | `< 0.80` |
| 이직예측 | 자동 액션 불가 (항상 사람 확인) | `< 0.70` |
| 온보딩 | `>= 0.90` (커리큘럼 초안만) | `< 0.70` |

### 4.3 신뢰도가 낮은 경우 UI 처리
React `ConfidenceWidget` 컴포넌트가 처리:
- `confidence < 0.7` → 카드 상단에 빨간색 배너:  
  *"이 추천은 신뢰도가 낮습니다. 근거와 주의사항을 확인하고 신중히 결정하세요."*
- `caution` 필드가 있으면 본문 하단에 노란색 박스로 표시
- `key_factors` 가 3개 미만이면 "근거 부족" 태그 자동 표시

### 4.4 신뢰도 기반 모니터링
- 주간 리포트: 모듈별 평균 confidence, 0.7 미만 비율 추이
- 거부율과 confidence의 상관관계 추적 → 프롬프트 개선 신호
- confidence가 일관적으로 낮은 입력 패턴 발견 시 입력 데이터 보강

---

## 5. Claude API 운영 정책

### 5.1 모델 및 버전
- **모델**: `claude-opus-4-7` (모든 모듈 공통)
- 모델 업그레이드는 별도 검토 후 일괄 변경. `metadata.model` 컬럼으로 추적 가능

### 5.2 안전장치
- **JSON 파싱 실패 시 1회 자동 재시도** (system 프롬프트에 "JSON만 응답" 재강조)
- **타임아웃**: 30초. 초과 시 추천 생성 실패 처리, 담당자에게 수동 검토 요청 알림
- **Rate limiting**: API Gateway에서 모듈별 분당 호출 한도 설정 (채용 60/min, 성과 30/min, 이직 10/min, 온보딩 30/min)
- **PII 마스킹**: 이력서·평가 데이터에서 주민번호·연락처 등 식별 정보는 호출 전 마스킹

### 5.3 비용·토큰 관리
- 모든 호출의 `input_tokens`, `output_tokens`, `latency_ms` 를 `ai_recommendations.metadata` 에 기록
- 월간 모듈별 토큰 소비 대시보드 (`/admin/usage`)
- 입력이 큰 모듈(채용 이력서, 성과 KPI)은 사전 요약·필터링으로 토큰 절감

### 5.4 편향성·공정성
- 채용·성과 모듈은 분기별로 `key_factors` 통계 분석 → 보호 속성 관련 요인이 등장하지 않는지 점검
- 거부된 추천의 사유를 분류해 시스템 프롬프트 개선 사이클에 반영
- 모든 추천에는 `caution` 필드를 통해 AI 한계를 명시적으로 전달
