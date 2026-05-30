# 02. 채용 자동화 모듈 AI 동작 명세

작성자: ai-recruitment-dev
대상 코드: `src/modules/recruitment/`
참조 문서: `01_architecture.md`, `01_data_schema.md`, `01_ai_strategy.md`

이 문서는 채용 모듈이 어떤 입력을 받아 Claude API 를 어떻게 호출하고, 결과를 `ai_recommendations` 테이블에 어떤 구조로 적재하며, HR 담당자의 승인 워크플로우와 어떻게 맞물리는지를 정의한다. ai-workflow-dev, ai-performance-dev, ai-onboarding-dev 가 이 문서를 데이터 계약으로 참조한다.

---

## 1. 구현된 API 엔드포인트

마운트 경로 prefix: `/api/v1/recruitment`

| Method | Path | 설명 | 인증 | 요청 본문 핵심 | 응답 핵심 |
|--------|------|------|------|----------------|-----------|
| POST | `/analyze` | 이력서 분석 + 적합도 스코어링. 결과는 PENDING 으로 `ai_recommendations` 저장. | JWT (HR Manager, HR Admin) | `{ application_id }` 또는 `{ resume_text, jd, required_skills[], preferred_skills[], candidate_name, candidate_email, job_posting_id, job_title }` | `{ application_id, recommendation_id, status, confidence, flagged, recommendation }` |
| GET | `/pending` | 승인 대기 중인 채용 추천 목록 (PENDING). | JWT (HR Manager, HR Admin) | Query: `limit, offset, min_confidence` | `{ module_type:'RECRUITMENT', count, items:[ai_recommendations row] }` |
| POST | `/:id/interview-questions` | 면접 질문 5개 생성 (`:id` = `application_id`). 별도 추천 레코드(`metadata.subtype='INTERVIEW_QUESTIONS'`)로 저장. | JWT (HR Manager, HR Admin) | `{}` (현재 입력 없음 — 기존 스크리닝 추천을 활용) | `{ application_id, recommendation_id, questions, confidence }` |
| POST | `/:id/approve` | 서류 결과 승인/수정/거부 (`:id` = `recommendation_id`). `ai_recommendations.status` 갱신 + `approval_history` 기록 + `applications.status` 후속 전이. | JWT (HR Manager) | `{ decision:'APPROVED'|'MODIFIED'|'REJECTED', actor_id, reason?, modified_content? }` | `{ recommendation_id, status, reviewed_by, reviewed_at }` |

에러 응답 표준:
- `400 invalid_*` — 필수 파라미터 누락/형식 오류
- `404 application_not_found` / `recommendation_not_found`
- `409 already_reviewed` — 이미 검토된 추천 재검토 시도
- `409 screening_not_found` / `resume_analysis_missing` — 선행 분석 부재
- `422 bias_detected` — 편향 키워드 감지 시 (`found_keywords` 동봉)

---

## 2. Claude API 프롬프트 구조

모든 호출은 공통 `callClaude(systemPrompt, userContent, options)` 함수를 통해서만 발생한다. `options.module = 'RECRUITMENT'`, `model = claude-opus-4-7`. 시스템 프롬프트 끝에는 `STANDARD_RESPONSE_INSTRUCTION` 이 자동 부착되어 표준 JSON 5필드 응답을 강제한다.

### 2.1 이력서 분석 — `services/resumeAnalyzer.js`

- temperature: `0.2`, maxTokens: `2000`
- userContent: `JSON.stringify({ resume: <resumeText> })`
- 시스템 프롬프트 핵심 지침:
  1. 성별·나이·생년월일·출신 학교명/서열은 추출 금지
  2. 사진·주소·연락처 무시
  3. 학력은 `최종 학위 수준`(고졸/학사/석사/박사)만 추출, 학교명 사용 금지
  4. JD 에 없는 요건으로 가감점 금지
  5. 정보 모호 시 confidence ↓, caution 명시

`recommendation` 필드 구조:
```json
{
  "skills": ["..."],
  "experience_years": 5,
  "key_experiences": ["..."],
  "education_level": "학사",
  "notable_achievements": ["..."]
}
```

### 2.2 적합도 스코어링 — `services/candidateScorer.js`

- temperature: `0.2`, maxTokens: `1500`
- 호출 전 `checkBias(jd + required_skills + preferred_skills)` 실행 → `BIAS_DETECTED` 시 Claude 호출 자체를 차단
- userContent:
  ```json
  { "jd": "...", "required_skills": [], "preferred_skills": [], "resume_analysis": { ... } }
  ```
- 시스템 프롬프트 핵심 지침: 01_ai_strategy.md §3.1 채용 시스템 프롬프트와 정렬

`recommendation` 필드 구조:
```json
{
  "decision": "PASS" | "HOLD" | "FAIL",
  "fit_score": 87,
  "matched_skills": ["..."],
  "missing_skills": ["..."]
}
```

극단값 탐지: `fit_score <= 0 || fit_score >= 100` → `metadata.flagged = true`, `metadata.flag_reason = 'EXTREME_SCORE'` 기록 (수동 검토 우선순위 상승 신호).

### 2.3 면접 질문 생성 — `services/interviewHelper.js`

- temperature: `0.4` (다양성 약간 허용), maxTokens: `1500`
- userContent:
  ```json
  { "jd": "...", "resume_analysis": { ... }, "scoring_result": { decision, fit_score, matched_skills, missing_skills } }
  ```
- 시스템 프롬프트 핵심 지침:
  1. 모든 질문은 STAR 기반·행동 기반·구체적
  2. 차별적 질문 절대 금지 (성별·나이·가족·종교·정치·지역·학교)
  3. JD 요구 역량과 `missing_skills` 우선 검증
  4. 정확히 5개, 서로 다른 역량 검증

`recommendation` 필드 구조:
```json
{
  "questions": [
    {
      "question": "...",
      "purpose":  "...",
      "category": "TECHNICAL" | "BEHAVIORAL" | "PROBLEM_SOLVING" | "COLLABORATION" | "LEADERSHIP"
    }
  ]
}
```

---

## 3. AI 응답 JSON 구조 (표준 + 채용 전용)

모든 채용 모듈 호출은 01_ai_strategy.md §2 의 표준 5필드 외피를 따른다.

```json
{
  "recommendation": { /* 위 §2 의 모듈별 구조 */ },
  "confidence":     0.0,
  "reasoning":      "1~3문장 근거 요약",
  "key_factors":    ["...", "..."],
  "caution":        null
}
```

`/analyze` 응답에서 `recommendation` 은 **분석 + 스코어링 통합 형태**로 저장된다:
```json
{
  "decision": "PASS",
  "fit_score": 87,
  "matched_skills": ["..."],
  "missing_skills": ["..."],
  "resume_analysis": {
    "skills": ["..."],
    "experience_years": 5,
    "key_experiences": ["..."],
    "education_level": "학사",
    "notable_achievements": ["..."]
  }
}
```

신뢰도 임계값(01_ai_strategy.md §4 표):
- `confidence >= 0.95` 및 `decision === 'PASS'` → 자동 승인 가능 후보 (UI 1-클릭 강조)
- `confidence < 0.75` → 2인 검토 권장 (UI 빨간색 경고)
- `decision === 'FAIL'` → confidence 무관 항상 사람 확인

---

## 4. 편향성 방지 구현

### 4.1 사전 키워드 검사 — `checkBias()`
`services/candidateScorer.js` 의 `BIAS_KEYWORDS` 목록:
```
젊은, 활발한, 남성, 여성, 남자, 여자, 미혼, 기혼,
○○대 출신, 명문대, 20대, 30대, 신입사원처럼, 아저씨, 아주머니
```
- 검사 대상: `jd + required_skills + preferred_skills` 합본 문자열
- 검출 시 `Error{ code:'BIAS_DETECTED', foundKeywords:[...] }` throw → 컨트롤러가 `422 bias_detected` 응답
- Claude 호출 자체를 차단하여 토큰 비용 절감

### 4.2 프롬프트 차원 방지
- 이력서 분석 프롬프트: 학교명/성별/나이/생년월일/사진/주소 사용 금지를 시스템 프롬프트에 명시
- 스코어링 프롬프트: "이름·나이·성별·출신지·출신 학교명" 평가 사용 금지 명시
- 면접 질문 프롬프트: 차별적 질문 카테고리 7종(성별·나이·가족·종교·정치·지역·학교) 명시적 차단

### 4.3 사후 모니터링 훅
- 모든 추천은 `key_factors` 를 저장 → 부서·연차·성별 집계 대시보드(`/admin/fairness`)에서 보호 속성 등장 점검
- 극단값(`fit_score`=0 or 100) 자동 플래그 → 편향 의심 케이스 우선 검토

---

## 5. ai_recommendations 테이블 연동 방식 (module_type='RECRUITMENT')

저장 컬럼 매핑:

| 컬럼 | 채용 모듈에서의 값 |
|------|---------------------|
| `module_type` | `'RECRUITMENT'` 고정 |
| `target_id` | `applications.id` |
| `recommendation_json` | 표준 5필드 JSON. `recommendation` 안에 채용 전용 구조(§3) |
| `confidence_score` | `recommendation_json.confidence` 와 동일값 (인덱싱용 사본) |
| `status` | 생성 시 `PENDING`. 승인 시 `APPROVED/MODIFIED/REJECTED` |
| `metadata` | `{ resume_analysis_metadata, scoring_metadata, flagged, flag_reason, subtype? }` |
| `reviewed_by` / `reviewed_at` / `review_note` | `/approve` 호출 시 채워짐 |

서브타입 구분:
- **스크리닝 추천(기본)**: `metadata.subtype` 미설정 (`null`). `/analyze` 가 생성. `/approve` 시 `applications.status` 전이를 트리거.
- **면접 질문 추천**: `metadata.subtype = 'INTERVIEW_QUESTIONS'` + `metadata.screening_recommendation_id`. `/:id/interview-questions` 가 생성. 승인 흐름은 동일하지만 `applications.status` 는 전이시키지 않음.

조회 API:
- `recommendation-store.listPending({ module_type:'RECRUITMENT', limit, offset, min_confidence })`
- `recommendation-store.findLatestForTarget({ module_type, target_id, subtype })`

`applications` 와의 동기화:
- 분석 직후 `applications.fit_score = recommendation.fit_score`, `status = PENDING_REVIEW`
- 승인 결정에 따라 `status` 전이 (§6.3 표 참고)

---

## 6. 승인 워크플로우 연동 포인트 (ai-workflow-dev 참조용)

### 6.1 상태 전이 다이어그램
```
[POST /analyze]
    → applications.status = AI_SCREENING
    → Claude 분석 + 스코어링
    → ai_recommendations INSERT (status=PENDING)
    → applications.status = PENDING_REVIEW
    → (알림 큐로 이벤트 push: NEW_RECRUITMENT_RECOMMENDATION)
[GET /pending] (HR 대시보드: ApprovalCard 표시)
[POST /:id/approve]
    → ai_recommendations.status = APPROVED|MODIFIED|REJECTED
    → approval_history INSERT (원본 스냅샷 + modified_content + reason)
    → applications.status 전이 (§6.3)
    → (이벤트 push: RECRUITMENT_DECISION_MADE)
```

### 6.2 워크플로우 모듈이 구독해야 할 이벤트
| 이벤트 | 발생 시점 | 페이로드 | 워크플로우 측 액션 |
|--------|-----------|----------|-------------------|
| `NEW_RECRUITMENT_RECOMMENDATION` | `/analyze` 완료 후 | `{ recommendation_id, application_id, confidence, flagged }` | HR Manager 인앱+이메일 알림. confidence < 0.7 면 긴급 플래그. |
| `RECRUITMENT_DECISION_MADE` | `/approve` 완료 후 | `{ recommendation_id, application_id, decision, final_status }` | APPROVED→PASS 면 면접 스케줄링 워크플로우 트리거. REJECTED 면 후보자 알림 메일 발송. |

### 6.3 결정 → `applications.status` 매핑
스크리닝 추천 (subtype=null) 의 `/approve` 처리 시:

| decision (HTTP body) | final recommendation.decision | 다음 applications.status |
|----------------------|-------------------------------|--------------------------|
| `APPROVED` | `PASS` | `INTERVIEW` |
| `APPROVED` | `HOLD` | `PENDING_REVIEW` (유지) |
| `APPROVED` | `FAIL` | `REJECTED` |
| `MODIFIED` | (modified_content 의 decision) | 위 매핑을 modified 기준으로 적용 |
| `REJECTED` | (무관) | `REJECTED` |

`INTERVIEW_QUESTIONS` subtype 추천의 `/approve` 는 `applications.status` 를 변경하지 않는다.

### 6.4 다른 모듈과의 연계 포인트
- **ai-performance-dev**: `applications.status='HIRED'` 전이 시점에 `employees` 마스터로 변환할 필드 매핑 협의 필요 (별도 문서 `02_hire_to_employee_mapping.md` 추후 작성).
- **ai-onboarding-dev**: `HIRED` 이벤트를 트리거로 `onboarding_plans` 생성 워크플로우 시작. payload 에 `application_id`, `job_posting_id`, `resume_analysis(skills, experience_years)` 동봉.
- **ai-workflow-dev**: 본 문서 §6.1~§6.3 의 상태 전이/이벤트 구조를 그대로 React `ApprovalCard` 데이터 바인딩 규약으로 사용.

---

## 7. 에러 핸들링 정책

- **Claude API 호출 실패** (네트워크/타임아웃/파싱 실패):
  - `callClaude()` 가 JSON 파싱 실패 시 1회 자동 재시도
  - 그래도 실패하면 `CLAUDE_PARSE_FAILED` throw → 컨트롤러는 `applications.status` 를 `AI_SCREENING` 으로 둔 채 수동 검토 큐로 이동시킨다 (별도 모니터링 대시보드 `/admin/manual-queue` 가 표시).
- **극단값 (0점 또는 100점)**: `metadata.flagged=true`로 저장. UI 에서 빨간 배지 + "이상값 검토" 가이드.
- **편향 키워드 감지**: 호출 자체를 차단하고 `422` 응답. JD 작성자에게 수정 요청.

---

## 8. 코드 위치 참조

```
src/modules/recruitment/
├── routes/recruitment.js                # Express 라우터
├── controllers/recruitmentController.js # 요청/응답 처리
├── services/
│   ├── resumeAnalyzer.js               # 이력서 분석 (Claude)
│   ├── candidateScorer.js              # 적합도 스코어링 + checkBias()
│   └── interviewHelper.js              # 면접 질문 생성 (Claude)
└── models/Application.js               # applications 테이블 모델

src/lib/
├── claude-client/callClaude.js         # 공통 Claude 호출 함수
└── recommendation-store/index.js       # ai_recommendations CRUD + review() 트랜잭션
```
