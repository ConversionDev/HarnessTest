# 02. 온보딩 / 교육 자동화 모듈 AI 동작 명세

본 문서는 `src/modules/onboarding/` 구현체의 AI 동작 계약(Contract)을 정의한다.
4개 모듈 공통 계약(`01_architecture.md`, `01_data_schema.md`, `01_ai_strategy.md`)
의 하위 명세이며, 본 명세와 충돌 시 공통 계약이 우선한다.

---

## 1. API 엔드포인트 요약

| 메서드 | 경로 | 설명 | Claude 호출 | DB 영향 |
|--------|------|------|-------------|---------|
| POST | `/api/v1/onboarding/generate-plan` | 신입 직원 개인화 커리큘럼 생성 | O | `onboarding_plans` INSERT (DRAFT) + `ai_recommendations` INSERT (PENDING) |
| POST | `/api/v1/onboarding/ask` | Q&A 챗봇 응답 | O (민감/지식없음은 차단) | `onboarding_qa_logs` INSERT |
| GET  | `/api/v1/onboarding/:employeeId/progress` | 진도 + 지연 판정 조회 | X | 읽기 전용 |
| GET  | `/api/v1/onboarding/training-recommendations/:employeeId` | 교육 과정 추천 | O | 활성 계획 있을 시 `ai_recommendations` INSERT |

모든 응답은 `01_ai_strategy.md §2` 의 표준 5필드 구조(`recommendation`, `confidence`, `reasoning`, `key_factors`, `caution`)를 따른다.

---

## 2. 커리큘럼 생성 로직

### 2.1 입력 데이터
```json
{
  "employee_id":      1234,
  "job_title":        "Backend Engineer",
  "department":       "Platform",
  "experience_years": 4,
  "required_skills":  ["Node.js", "PostgreSQL", "Kubernetes"],
  "skill_assessment": { "Node.js": 4, "PostgreSQL": 3, "Kubernetes": 1 },
  "internal_resources": [
    { "name": "사내 LMS - Kubernetes 입문", "type": "LECTURE", "url": "https://lms/.../k8s-101" }
  ],
  "language":         "ko",
  "start_date":       "2026-06-01",
  "target_end_date":  "2026-07-26"
}
```

### 2.2 Claude 프롬프트 구조
- **시스템 프롬프트**: `services/curriculumGenerator.js::SYSTEM_PROMPT`
  - 원칙 7개 명시(공식 자원 우선, 경력별 밀도 조절, 30/60/90 목표 필수, 사전 보유 스킬 제외 등)
  - 외국인 직원(`language != 'ko'`)인 경우 영어 자원 우선
  - 표준 응답 구조(`STANDARD_RESPONSE_INSTRUCTION`) 자동 부착(callClaude 내부)
- **user content**: 입력 데이터 + `experience_level` 분류 결과(`JUNIOR/MID/SENIOR`)를 JSON 으로 전달
- **호출 파라미터**: `module='ONBOARDING'`, `maxTokens=3000`, `temperature=0.3`

### 2.3 출력 형태 (recommendation 필드)
```json
{
  "curriculum": [
    {
      "week": 1,
      "title": "오리엔테이션",
      "modules": [
        {
          "name":         "회사 미션·비전 워크숍",
          "type":         "LECTURE" | "TASK" | "MEETING" | "READING" | "PRACTICE",
          "duration_hours": 2,
          "resource_url":   "https://wiki.company/...",
          "completion_check": "워크숍 참여 + 요약 제출",
          "is_external":    false
        }
      ],
      "goals": ["회사 비즈니스 모델 이해"]
    }
  ],
  "estimated_weeks": 8,
  "key_contacts": ["멘토", "HR Buddy", "직속 매니저"],
  "30_60_90_goals": {
    "day30": "...",
    "day60": "...",
    "day90": "..."
  }
}
```

### 2.4 경력 수준별 기본 정책
| 카테고리 | experience_years | 기본 주차 |
|---------|------------------|-----------|
| JUNIOR  | 0~2              | 8~12주    |
| MID     | 3~7              | 4~6주     |
| SENIOR  | 8년+             | 2~4주     |

### 2.5 폴백 처리
- Claude 호출 실패 또는 JSON 파싱 2회 실패 시 `buildFallbackCurriculum()` 의 표준 템플릿 적용
- 폴백 응답은 `confidence = 0.50`, `caution` 에 "AI 개인화 실패, HR 검토 필요" 명시
- 응답 페이로드에 `fallback: true` 플래그 포함

### 2.6 DB 영향
1. `onboarding_plans` 에 `status='DRAFT'`, `curriculum`/`job_profile`/`skill_assessment` 저장
2. `ai_recommendations` 에 `module_type='ONBOARDING'`, `target_id=onboarding_plans.id`, `status='PENDING'` 저장
3. HR 담당자 검토 → APPROVED 시 `onboarding_plans.status='ACTIVE'` 로 전환 (공통 승인 워크플로우)

---

## 3. Q&A 지식베이스 구조와 응답 전략

### 3.1 지식베이스 문서 스키마
`req.app.locals.knowledgeBase` 는 배열 또는 `{ search(question) }` 인터페이스를 가진다.
각 문서 객체:
```json
{
  "id":      "policy-leave-001",
  "title":   "연차 휴가 정책",
  "section": "신청 절차",
  "url":     "https://wiki.company/policies/leave",
  "content": "연차는 매 분기 초에 ...",
  "tags":    ["연차", "휴가", "정책"]
}
```

문서 카테고리(예시): 인사/복지 정책, 사내 도구 사용법, 보안 가이드, 직무 가이드, 조직도/연락처, 출입/장비 안내.

### 3.2 검색 방식
- 현재 구현: 단순 키워드 토큰 매칭(`retrieveRelevantDocs`), `topK = 3`
- 향후 확장 포인트: BM25 / 임베딩 기반 벡터 검색으로 교체 (인터페이스 동일)

### 3.3 응답 전략 (3단 게이트)
| 단계 | 조건 | 처리 |
|------|------|------|
| 1. 민감도 필터 | 질문에 급여/평가/징계 키워드 포함(`SENSITIVE_PATTERNS`) | 즉시 차단, `HR_ESCALATION_MESSAGE` 반환, `blocked=true`, `confidence=0.0` |
| 2. 지식 매칭 | 관련 문서 0건 | 에스컬레이션 응답, `confidence=0.30`, `escalated=true` |
| 3. Claude 호출 | 관련 문서 있음 | RAG 시스템 프롬프트 + 문서 본문으로 호출. `confidence < 0.6` 또는 `needs_human=true` 시 에스컬레이션 표시 |

### 3.4 Claude 호출 파라미터
- 시스템 프롬프트: `services/qaResponder.js::QA_SYSTEM_PROMPT`
- 응답에 `sources[]` 와 `needs_human` 플래그를 강제
- `maxTokens=1500`, `temperature=0.1` (사실성 강조)

### 3.5 응답 페이로드 (HTTP 200)
```json
{
  "answer":      "...",
  "sources":     [{ "title": "...", "section": "...", "url": "..." }],
  "needs_human": false,
  "confidence":  0.86,
  "reasoning":   "...",
  "caution":     null,
  "blocked":     false,
  "escalated":   false
}
```

### 3.6 로깅 (감사용)
- 모든 호출은 `onboarding_qa_logs` 에 저장:
  `(onboarding_plan_id, question, ai_answer, confidence, escalated_to_human, created_at)`
- 동시에 `onboarding_plans.qa_interaction_count` 를 +1
- 추후 개선: `escalated=true` 비율이 특정 카테고리에서 높아지면 지식베이스 보강 알림

---

## 4. 온보딩 완료 이벤트 구조 (이직예측 모듈이 소비)

진도 100% 도달 시 `ONBOARDING_COMPLETED` 이벤트를 발행한다. 이직예측(Retention) 모듈은
이 이벤트를 구독하여 직원의 `status` 전환(`ONBOARDING → ACTIVE`) 및 위험 모니터링 시작을 처리한다.

### 4.1 발행 시점
- `progressTracker.updateProgress(...)` 호출 결과 `progress_percent >= 100` 이고
  `onboarding_plans.status` 가 `COMPLETED` 로 갱신된 경우 1회 발행.

### 4.2 페이로드
```json
{
  "event":        "ONBOARDING_COMPLETED",
  "employee_id":  1234,
  "plan_id":      5678,
  "completed_at": "2026-08-15T03:21:00.000Z",
  "total_weeks":  8,
  "qa_interaction_count": 47
}
```

### 4.3 구독자 통신 계약 (요약)
- **Retention 모듈**: 위험 모니터링 베이스라인 시작, 첫 risk_records 생성을 90일 시점으로 스케줄.
- **Performance 모듈**: 첫 평가 사이클 진입 가능 상태로 표시.
- **HR Dashboard**: NotificationBell 에 "온보딩 완료" 카드 표시.

이벤트 버스 인터페이스: `req.app.locals.eventBus.publish(eventName, payload)`.
구체 구현(Kafka, NATS, in-memory)은 운영 환경에 따라 주입.

---

## 5. 진도 추적 알림 기준

### 5.1 지연 산정
`OnboardingPlan.computeDelay()` 는 다음을 계산:
```
expected  = (now - start_date) / (target_end_date - start_date) * 100
delayedBy = expected - actual_progress_percent
```

### 5.2 단계별 임계값 (services/progressTracker.js::DELAY_THRESHOLDS)
| 심각도 | delayedBy | 알림 대상 |
|--------|-----------|-----------|
| OK     | < 20%     | (알림 없음) |
| WARNING  | 20% ≤ x < 30% | 멘토 |
| ALERT    | 30% ≤ x < 50% | 멘토 + HR 매니저 |
| CRITICAL | x ≥ 50%       | 멘토 + HR 매니저 + 직속 매니저 |

### 5.3 알림 채널
- 인터페이스: `req.app.locals.notifier` 에 다음 메서드가 있어야 함
  - `notifyMentor(employeeId, ctx)`
  - `notifyHRManager(employeeId, ctx)`
  - `notifyDirectManager(employeeId, ctx)`
- 공통 워크플로우(`notifications` 테이블)에 적재되며, 인앱+이메일 디스패치는 공통 모듈 책임.

### 5.4 배치 작업
- 매주 1회 `progressTracker.sweepDelayedPlans(db)` 를 스케줄러에서 호출.
- 모든 `status='ACTIVE'` 계획에 대해 지연 판정 + 단계별 알림.

### 5.5 개인 페이스 존중
- 진도가 예상치를 초과(앞서감)할 경우는 알림 미발생.
- 향후 확장: 앞서가는 경우 다음 주차 모듈 자동 활성화 옵션.

---

## 6. ai_recommendations 연동 (module_type='ONBOARDING')

### 6.1 저장 시점과 target_id 매핑
| 액션 | target_id | recommendation_json 내용 |
|------|-----------|---------------------------|
| 커리큘럼 생성(`POST /generate-plan`) | `onboarding_plans.id` (방금 INSERT 된 DRAFT) | 표준 5필드 + recommendation에 `curriculum`, `estimated_weeks`, `key_contacts`, `30_60_90_goals` |
| 교육 추천(`GET /training-recommendations/:id`) | 활성 계획 `onboarding_plans.id` (있을 경우만) | 표준 5필드 + recommendation에 `gap_analysis`, `recommended_courses` |
| Q&A 응답 | 저장하지 않음 (`onboarding_qa_logs` 사용) | - |

### 6.2 저장 필드
- `module_type`: `'ONBOARDING'`
- `target_id`: 위 표 참조
- `recommendation_json`: 5필드 표준 구조 그대로
- `confidence_score`: `recommendation_json.confidence` 와 동일
- `metadata`: `callClaude()` 가 반환한 `{ model, module, input_tokens, output_tokens, latency_ms, stop_reason }`
- `status`: 항상 `'PENDING'` 으로 시작 (HR 승인 워크플로우)

### 6.3 승인 결과 처리
- `APPROVED` → `onboarding_plans.status = 'ACTIVE'`, `start_date` 설정(미설정 시 today)
- `MODIFIED` → `onboarding_plans.curriculum` 을 `approval_history.modified_content` 로 교체, `status='ACTIVE'`
- `REJECTED` → `onboarding_plans.status = 'CANCELLED'`, 사유는 `approval_history.reason`

### 6.4 신뢰도 임계값 (01_ai_strategy.md §4.2 적용)
| confidence | 정책 |
|------------|------|
| ≥ 0.90 | 커리큘럼 초안에 한해 "원클릭 승인" 표시. 자동 승인은 운영 정책에 따라 옵션. |
| 0.70 ~ 0.90 | 표준 검토 |
| < 0.70 | "2인 검토 권장" 플래그. `caution` 강조 표시. |

---

## 7. 다국어 지원

- 입력에 `language` 필드(`ko`, `en` 등) 전달 시 Claude 시스템 프롬프트가 영어 자원 우선 추천하도록 동작.
- Q&A 응답도 동일 언어로 반환되며, 지식베이스 문서 자체가 다국어인 경우 별도 검색 로직 필요(향후 확장).

---

## 8. 에러 처리 정책

| 상황 | 처리 |
|------|------|
| 커리큘럼 생성 시 Claude 실패 | `buildFallbackCurriculum()` 으로 표준 템플릿 반환, `fallback=true`, `confidence=0.50` |
| Q&A 시 Claude 실패 | HR 에스컬레이션 메시지 반환, `escalated=true`, `confidence=0.0` |
| 교육 추천 시 Claude 실패 | 단순 갭 계산(`computeSimpleGaps`) 폴백, `fallback=true`, `confidence=0.45` |
| DB 미연결 | 진도 조회는 503, 다른 엔드포인트는 AI 응답만 반환하고 DB 영향 생략 |
| 민감 질문 | 즉시 차단, AI 호출 없음 |

---

## 9. 다른 에이전트와의 통신 계약 (Phase 2 팀)

| 상대 에이전트 | 통신 내용 | 본 모듈의 역할 |
|---------------|-----------|----------------|
| `ai-recruitment-dev` | 합격자 → 온보딩 트리거 | 합격자 페이로드에서 `employee_id`, `job_title`, `department`, `experience_years`, `required_skills` 를 받아 `POST /generate-plan` 호출 |
| `ai-retention-dev`   | 온보딩 완료 이벤트 소비 | `ONBOARDING_COMPLETED` 이벤트 발행자 (§4) |
| `ai-performance-dev` | 온보딩 기간 평가 기준 | 온보딩 기간(target_end_date 이전) 직원은 별도 평가 기준 적용 요청 |
| `ai-workflow-dev`    | 멘토 승인 플로우 | `onboarding_plans` 완료 확인을 멘토가 승인하는 단계 워크플로우 필요 |

---

## 10. 디렉토리 구조

```
src/modules/onboarding/
├── routes/
│   └── onboarding.js                # Express 라우터
├── controllers/
│   └── onboardingController.js      # HTTP 컨트롤러 (서비스 위임)
├── services/
│   ├── curriculumGenerator.js       # 개인화 커리큘럼 생성 (Claude)
│   ├── qaResponder.js               # Q&A RAG 응답 (Claude + 지식베이스)
│   ├── trainingRecommender.js       # 교육 추천 (Claude)
│   └── progressTracker.js           # 진도/지연/알림/완료 이벤트
└── models/
    └── OnboardingPlan.js            # onboarding_plans 테이블 모델
```

> `onboarding_qa_logs` 는 별도 모델 클래스 없이 컨트롤러 내 SQL 로 INSERT (간단한 append-only 테이블).
> 사용량이 늘면 별도 모델로 분리 가능.
