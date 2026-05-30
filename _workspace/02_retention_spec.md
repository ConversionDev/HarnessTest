# 02. 이직예측 / 리텐션 AI 모듈 동작 명세

본 문서는 `src/modules/retention/` 에 구현된 이직예측 자동화 모듈의 외부 계약과 내부 동작을 정의한다. 본 모듈은 성과평가 모듈(`ai-performance-dev`) 의 `kpi_records` 스키마와 `getKpiTrend()` 헬퍼를 소비한다.

- **모듈 코드 경로**: `src/modules/retention/`
- **module_type 값**: `RETENTION` (공통 `ai_recommendations` 테이블에서 분기 키)
- **참고 문서**: `01_architecture.md`, `01_data_schema.md`, `01_ai_strategy.md`, `02_performance_spec.md`

---

## 1. 구현된 API 엔드포인트

모든 라우트는 API Gateway 의 `/api/v1` 프리픽스 + JWT 인증 + Rate limit (분당 10) 을 거치며,
**라우터 내부 `requireHrRole` 미들웨어** 가 추가로 `role ∈ {HR_MANAGER, HR_ADMIN}` 을 강제한다.
이 외 역할(직속 상관 포함) 은 403 으로 차단된다.

| 메서드 | 경로 | 설명 | 핸들러 |
|--------|------|------|--------|
| GET | `/api/v1/retention/high-risk` | HIGH 위험 직원 목록 | `retentionController.listHighRisk` |
| GET | `/api/v1/retention/department-report` | 부서별 위험 현황 대시보드 (집계만) | `retentionController.getDepartmentReport` |
| GET | `/api/v1/retention/:employeeId` | 개인 위험도 상세 + 히스토리 | `retentionController.getEmployeeRisk` |
| POST | `/api/v1/retention/:id/approve` | 리텐션 액션 승인/수정/거부 | `retentionController.approveRetentionAction` |

### 1.1 GET `/high-risk`

- 쿼리: `page`, `pageSize`, `departmentId?`, `minScore?`(0~100)
- 응답: 각 직원의 가장 최근 risk_records 중 `risk_level=HIGH` 행만, 점수 내림차순 페이지네이션
- 응답 항목에는 `risk_score` 가 0~100 범위로 환산되어 노출된다 (DB 컬럼은 0~1)

### 1.2 GET `/:employeeId`

- 입사 3개월 미만 또는 직원 없음:
  - 404 (`NOT_FOUND`) 또는 422 (`INSUFFICIENT_DATA`)
- 응답:
  - `employee` (이름·부서·직급·근속)
  - `latest_record` (위험 레벨, 점수, behavior_signals, primary_risk_factors, recommendation, 승인 상태)
  - `history[]` (최근 12건의 risk_level / score 추이)
  - `pending_approval` (대기 중인 `ai_recommendations` 행, 없으면 null)

### 1.3 GET `/department-report`

- 쿼리: `periodDays?` (기본 30, 최대 365)
- **개별 직원 식별자는 응답에 포함되지 않는다** — 집계만 반환
- 부서 표본 < 5 명이면 비율/분포를 `null` 로 마스킹하고 `sample_status='INSUFFICIENT_SAMPLE'` 표시 (재식별 방지)
- 응답 핵심:
  - `overall`: `eligible_count`, `distribution{HIGH,MEDIUM,LOW}`, `avg_score`, `high_risk_rate`
  - `by_department[]`: 부서별 위 지표

### 1.4 POST `/:id/approve`

- URL Param `:id` = `ai_recommendations.id`
- Body:
  ```json
  {
    "decision": "APPROVED" | "MODIFIED" | "REJECTED",
    "modified_content": { "recommended_actions": [...] },  // MODIFIED 필수
    "reason": "거부/수정 사유"                                // REJECTED/MODIFIED 필수
  }
  ```
- 동작 순서:
  1. `ai_recommendations.status` 갱신 (`PENDING` 만 처리, 그 외 409)
  2. `approval_history` 행 추가 (감사 추적)
  3. `APPROVED`/`MODIFIED` 시 워크플로우 모듈에 액션 스케줄 (`workflowService.scheduleRetentionAction`)
  4. `risk_records.taken_actions` 에 누적
  5. 처리 결과 알림 발송

긴급도(`urgency`) → 워크플로우 우선순위 매핑:

| AI 응답 urgency | 워크플로우 priority |
|----------------|---------------------|
| 즉시 / IMMEDIATE | P0 |
| 1주 / WEEK | P1 |
| 1개월 / MONTH | P2 |

---

## 2. 위험 피처 (Feature) 목록

`services/featureCollector.js::collectFeatures(employeeId)` 가 단일 진입점이며, 다음 피처를 병렬 수집한다.

| 피처 | 소스 테이블 / 헬퍼 | 설명 | 위험 방향 |
|------|--------------------|------|----------|
| performance_trend | **performance 모듈 `getKpiTrend()` 헬퍼** | 최근 4기간 가중평균 달성률 시계열 + `declining` 플래그 | 직전 2기간 대비 최근 2기간이 0.85× 미만이면 위험 ON |
| tenure_months | `employees.hire_date` | 입사 후 경과 월수 | 12~24개월 구간 최고 위험 (AI 가 맥락으로 해석) |
| time_since_promotion_months | `promotion_history` | 마지막 직급 상승 이후 경과 월수 | 길수록 위험 |
| compensation_vs_market | `compensations` + `market_compensation_view` | 동일 직급 시장 평균 대비 비율 | 1.0 미만 = 시장 이하, 낮을수록 위험 |
| attendance_pattern_30d | `attendance_records` | 최근 30일 지각/조퇴/결근 + `late_trend(INCREASING/STABLE/DECREASING)` | 증가 시 위험 |
| onboarding_completion_rate | `onboarding_plans` (1년 이내 신입 한정) | 커리큘럼 진행률 0~1 | 낮을수록 위험 |
| peer_feedback_change | `peer_feedback` | 최근 3개월 vs 직전 3개월의 협업 키워드 언급량 | 절반 이상 감소 시 `collaboration_mention_drop=true` |
| recent_events | `employee_events` | 최근 6개월 경고/팀 변경/상관 변경 이벤트 | 복합 이벤트 시 위험 |
| internal_post_view_count_30d | `internal_post_views` | 사내 채용 공고 조회수 | 높을수록 위험 |

### 2.1 명시적으로 제외되는 보호 특성

다음 정보는 **수집되지 않으며 Claude 호출 페이로드에도 포함되지 않는다**:

- 이름, 이메일, 사번
- 성별, 나이, 생년월일
- 결혼 여부, 가족 구성
- 출신지, 국적
- 종교, 정치 성향

`features.collectFeatures()` 가 반환하는 `employee_meta` 에는 의도적으로 `id`, `department_id`, `job_grade_id`, `tenure_months` 만 포함된다. 이름 등은 응답 가공 단계에서만 별도 조회되어 HR 대시보드에 표시되고, Claude 입력에는 절대 들어가지 않는다.

### 2.2 신입(3개월 미만) 제외

`featureCollector` 가 `tenure_months < 3` 이면 `{ eligible: false, reason: 'INSUFFICIENT_TENURE' }` 를 반환한다. `dailyRiskJob` 은 이를 보고 Claude 호출을 건너뛰고 `skipped` 카운터를 증가시킨다.

---

## 3. 성과 모듈 데이터 연동 방식

### 3.1 호출 방식

```javascript
// src/modules/retention/services/featureCollector.js
const performanceAggregator = require('../../performance/services/dataAggregator');

const series = await performanceAggregator.getKpiTrend(employeeId, 4);
// → [{ period_year, period_type, overall_rate, count }, ...]  (최신 순)
```

- 본 모듈은 **`kpi_records` 테이블에 직접 SQL 을 발행하지 않는다**.
- 성과 모듈이 노출한 `getKpiTrend(employeeId, periodsBack)` 만 사용 → 02_performance_spec.md §3.2 의 데이터 계약 준수.
- 컬럼 추가는 자유롭게 받지만, 성과 모듈이 컬럼 이름·의미를 변경하면 본 모듈도 같이 합의해야 한다 (계약 변경).

### 3.2 하락 추세 시그널 산출

- 02_performance_spec.md §3.2 권장 규칙을 그대로 적용:
  - 직전 2기간 평균 vs 더 이전 2기간 평균
  - `recent2 < prior2 × 0.85` 이면 `performance_trend.declining = true`
- 단일 기간 데이터 (series.length < 4) 면 declining 은 항상 `false` (변동성 노이즈 방지).

### 3.3 등급 하락 추세 (확장 포인트)

현재 구현은 KPI 가중평균 추세만 사용한다. 향후 `evaluations.final_grade` 의 등급 변화도 활용하려면 02_performance_spec.md §3.4 의 컬럼 계약 (`evaluations.final_grade`, `finalized_at`) 을 사용해 추가 시그널을 만들 수 있다.

---

## 4. 위험 레벨 기준

`services/riskAssessor.js::RISK_LEVEL_THRESHOLDS` 가 본 모듈의 단일 진실 공급원이며, Claude 시스템 프롬프트와 응답 정규화 양쪽에서 동일하게 사용된다.

| risk_level | 0~100 점수 구간 | 의미 | 권장 처리 |
|-----------|----------------|------|----------|
| HIGH | 70 ~ 100 | 복합 위험 신호 다수, 단기 이탈 가능성 농후 | 즉시 면담 + HR 즉시 알림 |
| MEDIUM | 40 ~ 69 | 일부 위험 신호, 관찰 강화 필요 | 관찰 강화, 1주 내 점검 |
| LOW | 0 ~ 39 | 정기 모니터링으로 충분 | 분기 1회 모니터링 |

### 4.1 저장 시 점수 환산

- 01_data_schema.md 의 `risk_records.risk_score` 는 `NUMERIC(4,3)` 으로 0~1 범위다.
- 본 모듈은 AI 응답의 0~100 정수를 저장 직전에 `score/100` 으로 변환한다.
- API 응답에는 다시 0~100 로 환산하여 노출한다 (HR 대시보드 UX 일관성).

### 4.2 enum 일관성 안전장치

`riskAssessor.sanitizeResponse()` 가 응답을 검증한다:
- `risk_level` 이 enum (HIGH/MEDIUM/LOW) 밖이면 `risk_score` 기반으로 보정 + confidence 강등 + caution 추가
- `risk_level` 과 `risk_score` 가 모순(예: HIGH 인데 score=30) 이면 점수 기준으로 레벨 재계산 + caution 추가
- `recommended_actions[].urgency` 가 enum (즉시/1주/1개월) 밖이면 해당 액션 제거

### 4.3 스키마 enum 과의 관계

- `01_data_schema.md` 의 `risk_level_enum` 에는 `CRITICAL` 이 포함되어 있으나, 본 모듈은 사용하지 않는다.
- 운영상 CRITICAL 가 필요해지면 HIGH 와 별도 임계값/알림 강도를 정의하는 별도 변경이 필요하다.

---

## 5. 프라이버시 보호 구현

### 5.1 접근 권한 제한

- **라우터 가드**: `requireHrRole` 미들웨어가 모든 `/api/v1/retention/*` 엔드포인트에 적용된다. `role ∈ {HR_MANAGER, HR_ADMIN}` 만 통과.
- **직속 상관 차단**: 일반 `MANAGER` 역할은 본인 부하의 위험도도 직접 조회할 수 없다. 낙인 방지·인사 불이익 방지를 위한 핵심 정책.
- **승인 액터 검증**: `POST /:id/approve` 는 `req.user.employee_id` 가 없으면 401 반환, 처리자 ID 는 `approval_history.actor_id` 에 기록되어 영구 감사 추적.

### 5.2 데이터 최소화

- `featureCollector` 가 Claude 에 전달하는 페이로드는 `employee_meta = { id, department_id, job_grade_id, tenure_months }` 만 포함한다.
- 이름·이메일·연락처·생년월일은 절대 포함되지 않는다.
- 시스템 프롬프트가 명시적으로 보호 특성 사용 금지를 지시한다.

### 5.3 집계 응답의 재식별 방지

- `GET /department-report` 응답은 개별 직원 식별자를 포함하지 않는다.
- 부서 표본 < 5 인 경우 분포·평균·비율 모두 `null` 마스킹 + `sample_status='INSUFFICIENT_SAMPLE'` 표시.
- 이는 `models/RiskRecord.js::MIN_DEPT_SAMPLE = 5` 상수로 일원화된다.

### 5.4 감사 추적

- 모든 승인/수정/거부는 `approval_history` 에 `original_content` (당시 추천 스냅샷) 와 함께 저장된다.
- HR 담당자 본인의 조회 로그는 API Gateway 의 표준 audit-log 로 누적되며, 비정상 패턴(반복 조회, 야간 조회) 은 별도 모니터링 대상이다.

### 5.5 결과 활용 제한

- 위험도 정보는 인사 불이익(평가 감점, 승진 누락 등) 에 사용하지 않는다 — 이는 정책적 약속이며 시스템 차원에서는 권한 분리(performance/promotion 모듈이 risk_records 를 읽지 않음) 로 보강한다.
- Claude 시스템 프롬프트도 동일한 원칙을 명시적으로 포함한다.

---

## 6. `ai_recommendations` 연동 (module_type = 'RETENTION')

### 6.1 저장 흐름

```
dailyRiskJob.processEmployee(employee)
  → featureCollector.collectFeatures(employee.id)
  → riskAssessor.assessRisk(featureBundle)             // Claude API
  → RiskRecord.create({ behavior_signals, risk_score, risk_level, recommended_actions })
  → recommendationStore.create({
      module_type: 'RETENTION',
      target_id: <employees.id>,                       // RETENTION 의 target_id 는 employee_id (01_data_schema.md)
      recommendation_json: <Claude 응답 5-필드 JSON>,
      confidence_score: <0~1>,
      metadata: { model, input_tokens, output_tokens, latency_ms, stop_reason, risk_record_id },
      status: 'PENDING'
    })
  → risk_level === 'HIGH' 이면 notify({ urgency: 'IMMEDIATE', recipients: HR_MANAGER/HR_BP })
```

### 6.2 `recommendation_json` 구조 (RETENTION 특화)

```json
{
  "recommendation": {
    "risk_level": "HIGH",
    "risk_score": 78,
    "primary_risk_factors": [
      "performance_trend.declining=true",
      "compensation_vs_market=0.84",
      "internal_post_view_count_30d=12"
    ],
    "recommendation": "즉시_면담",
    "recommended_actions": [
      { "type": "1ON1", "action": "직속 상관과 1:1 면담 즉시 진행", "urgency": "즉시", "expected_effect": "이직 의도 조기 파악" },
      { "type": "COMPENSATION_REVIEW", "action": "시장 평균 대비 보상 재검토", "urgency": "1주", "expected_effect": "보상 격차 해소" }
    ]
  },
  "confidence": 0.82,
  "reasoning": "성과 하락 추세와 시장 이하 보상이 동시에 관찰되며 사내 공고 조회량도 높음. 단일 시그널 아닌 복합 신호로 HIGH 판정.",
  "key_factors": ["...", "..."],
  "caution": null
}
```

### 6.3 승인 후 후속 액션

- HR 담당자가 ApprovalCard 에서 결정 → `POST /:id/approve` 호출
- 본 모듈이 직접 `approval_history` 행을 추가하고 (`auditLogger.record`),
  `APPROVED`/`MODIFIED` 시 `workflowService.scheduleRetentionAction` 으로 워크플로우에 등록.
- 등록된 액션은 `risk_records.taken_actions` 에 누적되어 사후 결과 분석에 사용된다.

### 6.4 신뢰도 정책

- 본 모듈은 **자동 액션 실행이 불가** (01_ai_strategy.md §4.2). 항상 사람 확인이 필요.
- confidence < 0.7 이면 2인 검토 권장.
- `caution` 필드는 응답 정규화 단계에서 enum 모순/데이터 부족이 발견되면 자동으로 채워진다.

---

## 7. 모듈 간 통신 / 책임 경계 요약

| 상대 모듈 | 인터페이스 | 본 모듈의 책임 |
|-----------|-----------|----------------|
| `ai-performance-dev` (성과) | `dataAggregator.getKpiTrend(employeeId, N)` | 성과 모듈의 공개 헬퍼만 호출. `kpi_records` 직접 SQL 금지 |
| `ai-onboarding-dev` (온보딩) | `onboarding_plans.progress_percent` | 1년 미만 신입에 한해 진행률 조회 (READ-ONLY) |
| `ai-workflow-dev` (승인/워크플로우) | `workflowService.scheduleRetentionAction(...)` | urgency → priority 매핑(P0/P1/P2) 전달 |
| 공통 인프라 | `callClaude()`, `recommendationStore`, `notify()`, `auditLogger.record()` | 표준 함수만 사용, 본 모듈은 도메인 로직만 담당 |

---

## 8. 에러 처리 / 운영 정책

| 케이스 | 응답 / 처리 |
|--------|-------------|
| HR 역할 아님 | 403 `FORBIDDEN` (라우터 가드) |
| 직원 미존재 | 404 `NOT_FOUND` |
| 입사 3개월 미만 | 422 `INSUFFICIENT_DATA` + `tenure_months` 반환 |
| `decision` enum 위반 / 필수 필드 누락 | 400 `INVALID_REQUEST` |
| 추천이 이미 처리됨 | 409 `ALREADY_REVIEWED` |
| Claude JSON 파싱 실패 | 공통 `callClaude` 가 1회 자동 재시도. 실패 시 배치 단위에서 `failed` 카운터 증가, 개별 직원은 다음 일자에 재시도 |
| risk_level enum 위반 | 점수 기반 자동 보정 + confidence 강등 + caution 기록 |
| 배치 중복 실행 | `batchLock.acquire(JOB_NAME)` 가 advisory lock 으로 차단 |

---

## 9. 배치 스케줄

| 항목 | 값 |
|------|----|
| 잡 이름 | `retention.dailyRiskJob` |
| 실행 시각 | 매일 07:00 KST (`0 7 * * *`) |
| 동시 처리 | 4 (Claude rate-limit 10/min 보호) |
| 잠금 | `batch_locks` 테이블 advisory lock |
| 실패 정책 | 개별 직원 실패는 로깅 후 진행. 배치 단위 결과는 `batch_logs` 에 기록 |
| HIGH 알림 | 발견 즉시 `urgency=IMMEDIATE` 로 HR 담당자 풀 + 부서 HR_BP 에 발송 |

---

## 10. 파일 위치 매핑

| 파일 | 절대 경로 |
|------|-----------|
| 라우터 | `C:\dev3\HarnessTest\src\modules\retention\routes\retention.js` |
| 컨트롤러 | `C:\dev3\HarnessTest\src\modules\retention\controllers\retentionController.js` |
| 피처 수집 | `C:\dev3\HarnessTest\src\modules\retention\services\featureCollector.js` |
| 위험도 평가 (Claude) | `C:\dev3\HarnessTest\src\modules\retention\services\riskAssessor.js` |
| 일일 배치 | `C:\dev3\HarnessTest\src\modules\retention\jobs\dailyRiskJob.js` |
| RiskRecord 모델 | `C:\dev3\HarnessTest\src\modules\retention\models\RiskRecord.js` |
