# 02. 성과평가 AI 모듈 동작 명세

본 문서는 `src/modules/performance/` 에 구현된 성과평가 자동화 모듈의 외부 계약(Data Contract)과 내부 동작을 정의한다. 이직예측 모듈(`ai-retention-dev`)을 비롯한 다른 모듈이 본 모듈의 데이터를 참조할 때 본 문서의 스키마를 따라야 한다.

- **모듈 코드 경로**: `src/modules/performance/`
- **module_type 값**: `PERFORMANCE` (공통 `ai_recommendations` 테이블에서 분기 키)
- **참고 문서**: `01_architecture.md`, `01_data_schema.md`, `01_ai_strategy.md`, `01_common_components.md`

---

## 1. 구현된 API 엔드포인트

모든 라우트는 API Gateway 의 `/api/v1` 프리픽스 + JWT 인증 + Rate limit (분당 30) 을 거친다.

| 메서드 | 경로 | 설명 | 핸들러 |
|--------|------|------|--------|
| POST | `/api/v1/performance/generate-draft` | 평가 초안 생성 (PENDING 으로 저장) | `performanceController.generateDraft` |
| GET  | `/api/v1/performance/pending` | 승인 대기 목록 조회 | `performanceController.listPending` |
| GET  | `/api/v1/performance/stats` | AI 초안 vs 최종 결정 비교 통계 | `performanceController.getStats` |

### 1.1 POST `/generate-draft`

**Request body**
```json
{
  "employeeId": 1042,
  "evaluatorId": 17,
  "periodYear": 2026,
  "periodType": "H1"
}
```

**Response 201 (정상)**
```json
{
  "evaluationId": 8821,
  "recommendationId": 19044,
  "status": "PENDING",
  "aiDraft": {
    "grade": "A",
    "draft_comment": "...",
    "strengths": ["..."],
    "development_areas": ["..."],
    "growth_vs_previous": "..."
  },
  "confidence": 0.86,
  "reasoning": "...",
  "key_factors": ["..."],
  "caution": null
}
```

**Response 422 (데이터 부족)**
- KPI 레코드 < 1 건 또는 동료 피드백 < 1 건이면 `INSUFFICIENT_DATA` 로 응답.
- `evaluations` 행은 생성되지만 `ai_draft_grade`/`ai_draft_comment` 는 NULL.
- Claude 호출은 수행하지 않으며 수동 평가 대기열로 분기된다.

### 1.2 GET `/pending`

- 쿼리: `page`, `pageSize`, `departmentId?`, `evaluatorId?`, `minConfidence?`
- `ai_recommendations` 의 PENDING 행을 `evaluations` / `employees` / `departments` 와 조인하여 `ApprovalCard` 가 직접 렌더링 가능한 view-model 로 응답한다.

### 1.3 GET `/stats`

- 쿼리: `periodYear`, `periodType`, `departmentId?`
- 핵심 산출:
  - `grade_match_rate` — AI 초안 등급과 최종 등급이 일치한 비율
  - `two_grade_gap_alerts` — AI vs 최종이 2등급 이상 차이난 건수 (검토 알림 트리거)
  - `grade_distribution.ai_draft` / `grade_distribution.final` — S/A/B/C/D 분포
  - `by_department[]` — 부서별 일치율, 평균 신뢰도 (부서 간 정규화 효과 모니터링)

---

## 2. 성과 데이터 집계 방식

`services/dataAggregator.js::aggregatePerformanceData(employeeId, periodStart, periodEnd)` 가 단일 진입점이며 6개 소스를 병렬 수집한다.

| 데이터 소스 | 테이블 | 집계 방식 |
|-------------|--------|-----------|
| KPI 달성률 | `kpi_records` | `(achievement_rate * weight)` 의 가중평균 (overall_rate, 0~1.5) |
| 프로젝트 기여도 | `project_members` JOIN `projects` | 기간 내 시작/종료된 프로젝트의 `contribution_pct` 목록 |
| 동료 피드백 | `peer_feedback` | 익명화된 텍스트 배열 (`anonymized_id`, `reviewer_role` 만 노출) |
| 자기평가 | `self_evaluations` | 기간 내 최신 1건의 `text` |
| 출결 | `attendance_records` | `(PRESENT 일수 / 총 일수)` (0~1) |
| 이전 등급 | `evaluations` | `final_grade IS NOT NULL` 인 가장 최근 평가 |
| 이전 KPI | `kpi_records` | 직전 기간의 평균 `achievement_rate` |

집계 결과는 단일 객체(`AggregatedPerformance`)로 묶여 컨트롤러 → 정규화 → 피드백 요약 → 평가 초안 생성 순으로 전달된다.

---

## 3. 성과 데이터 스키마 상세 (모듈 간 계약)

> **중요**: 이직예측 모듈(`ai-retention-dev`)이 본 스키마를 그대로 소비한다. 컬럼 추가는 호환 가능하나, 컬럼 삭제·이름 변경은 양 모듈 합의가 필요하다.

### 3.1 `kpi_records` 테이블

```sql
CREATE TABLE kpi_records (
  id                BIGSERIAL                  PRIMARY KEY,
  employee_id       BIGINT                     NOT NULL REFERENCES employees(id),

  -- 평가 기간 키 (evaluations 와 동일 enum 사용)
  period_year       INT                        NOT NULL,
  period_type       evaluation_period_enum     NOT NULL,

  -- KPI 메타
  goal_id           VARCHAR(50)                NOT NULL,    -- 사내 OKR/KPI 식별자
  goal_title        VARCHAR(200),
  target            NUMERIC(12,4)              NOT NULL,
  actual            NUMERIC(12,4)              NOT NULL,

  -- 달성률 (actual / target) — 0~1.5 범위 권장, 일부 KPI 는 초과 달성 허용
  achievement_rate  NUMERIC(5,4)               NOT NULL
                    CHECK (achievement_rate >= 0 AND achievement_rate <= 3),

  -- 가중치 (0~1) — 동일 직원의 KPI 합이 1.0 이 되도록 운영 권장
  weight            NUMERIC(4,3)               NOT NULL DEFAULT 1
                    CHECK (weight >= 0 AND weight <= 1),

  recorded_at       TIMESTAMPTZ                NOT NULL DEFAULT now(),

  created_at        TIMESTAMPTZ                NOT NULL DEFAULT now(),

  UNIQUE (employee_id, period_year, period_type, goal_id)
);

CREATE INDEX idx_kpi_employee_period
  ON kpi_records(employee_id, period_year DESC, period_type);
CREATE INDEX idx_kpi_recorded
  ON kpi_records(employee_id, recorded_at DESC);
CREATE INDEX idx_kpi_dept_avg
  ON kpi_records(employee_id, achievement_rate);   -- 정규화 모집단 쿼리용
```

### 3.2 성과 트렌드 쿼리 방식 (이직예측 모듈 공용)

이직예측의 `risk_records.behavior_signals` 중 "성과 하락 추세" 시그널은 본 모듈이 제공하는 다음 쿼리/헬퍼로 산출한다.

**최근 N기간 트렌드 헬퍼 (서비스 함수)**

```javascript
// src/modules/performance/services/dataAggregator.js
const { getKpiTrend } = require('src/modules/performance/services/dataAggregator');

// 최근 4기간의 가중평균 달성률
const trend = await getKpiTrend(employeeId, 4);
// 반환 예: [
//   { period_year: 2026, period_type: 'H1', overall_rate: 0.92, count: 5 },
//   { period_year: 2025, period_type: 'H2', overall_rate: 1.05, count: 5 },
//   { period_year: 2025, period_type: 'H1', overall_rate: 1.12, count: 4 },
//   { period_year: 2024, period_type: 'H2', overall_rate: 1.08, count: 5 }
// ]
```

**원시 SQL (이직예측 모듈이 직접 조회할 때)**

```sql
SELECT period_year,
       period_type,
       AVG(achievement_rate) AS overall_rate,
       COUNT(*)              AS kpi_count
FROM   kpi_records
WHERE  employee_id = $1
GROUP  BY period_year, period_type
ORDER  BY period_year DESC, period_type DESC
LIMIT  $2;          -- N기간 (예: 4)
```

**이직예측 신호 산출 규칙 (권장)**
- 직전 2기간 평균 < 가장 최근 2기간 평균 × 0.85 → "성과 하락 추세" 시그널 ON
- 단일 기간 데이터로는 시그널을 발생시키지 않음 (변동성 노이즈 방지)

### 3.3 `evaluations` 테이블 (스냅샷·확정값)

본 모듈은 `01_data_schema.md` 의 `evaluations` 테이블을 그대로 사용한다 (구조 변경 없음).

- `kpi_data` (JSONB) — 평가 시점의 `kpi_records` 스냅샷 배열
- `peer_feedback` (JSONB) — 익명화된 피드백 텍스트 스냅샷
- `ai_draft_grade` / `ai_draft_comment` — Claude 응답의 사본
- `final_grade` / `final_comment` / `finalized_at` — 평가자 승인 후 채움

### 3.4 이직예측 모듈이 읽는 컬럼 확정 목록

| 소스 | 읽는 컬럼 | 용도 |
|------|----------|------|
| `kpi_records` | `employee_id`, `period_year`, `period_type`, `achievement_rate`, `recorded_at` | 성과 트렌드 / 하락 추세 시그널 |
| `evaluations` | `employee_id`, `period_year`, `period_type`, `final_grade`, `finalized_at` | 등급 하락 추세 시그널 |

위 컬럼은 본 모듈이 **계약(Contract)** 으로 유지한다 — 컬럼 이름·타입·의미를 임의 변경하지 않는다.

---

## 4. Claude API 프롬프트 구조

본 모듈은 **두 번의 Claude 호출**을 사용한다. 둘 다 `01_ai_strategy.md` 의 공통 `callClaude()` 와 표준 5-필드 JSON 응답 규약을 따른다.

### 4.1 1차 호출 — 동료 피드백 요약

- 파일: `services/feedbackSummarizer.js`
- 입력: 익명화된 피드백 텍스트 배열 + 응답자 역할 분포
- 시스템 프롬프트 핵심:
  - 특정 동료 의견의 편중 방지 (3명 이상 반복 언급된 패턴만 핵심 강점/개선점)
  - 단일 의견은 "단일 의견"으로 표시하고 비중 낮춤
  - 응답자 < 5명 이면 confidence 0.75 이하로 강등
  - 모순되는 피드백은 caution 에 명시
- `recommendation` 구조:
  ```json
  {
    "strengths": ["..."],
    "improvements": ["..."],
    "collaboration": "...",
    "summary": "...",
    "consensus_level": "HIGH" | "MEDIUM" | "LOW"
  }
  ```

### 4.2 2차 호출 — 평가 초안 + 등급 추천

- 파일: `services/evaluationDrafter.js`
- 입력: 정량 데이터(KPI, normalized_score, 출결, 프로젝트) + 정성 요약(피드백 요약, 자기평가) + 이전 기간 비교 데이터
- 시스템 프롬프트 핵심:
  - **일관성**: normalized_score 기반 결정적 등급 매핑 기준 제시
    | normalized_score 구간 | 추천 등급 |
    |------------------------|----------|
    | `>= 1.20` | S |
    | `1.05 ~ 1.20` | A |
    | `0.90 ~ 1.05` | B |
    | `0.70 ~ 0.90` | C |
    | `< 0.70` | D |
  - 정성 데이터는 ±1 단계 범위 내에서만 조정 근거로 사용 (과도한 편향 방지)
  - 평가문은 구체적 행동 사례 중심 (단순 "좋음" 금지)
  - 차별적 표현 금지 (외모/나이/성별/출신지)
  - 이전 기간 대비 성장도(`growth_vs_previous`) 분석을 필수 포함
- `recommendation` 구조:
  ```json
  {
    "grade": "S" | "A" | "B" | "C" | "D",
    "draft_comment": "...",
    "strengths": ["..."],
    "development_areas": ["..."],
    "growth_vs_previous": "...",
    "key_metrics": {
      "normalized_score": 1.08,
      "kpi_overall_rate": 1.05,
      "attendance_rate": 0.98
    }
  }
  ```

### 4.3 안전장치
- 응답 등급이 enum 을 벗어나면 (`S/A/B/C/D` 외) confidence 를 0.5 이하로 강등하고 `caution` 에 사유 명시.
- temperature = 0.2 (일관성 우선).
- 모든 호출의 input/output tokens, latency 는 `ai_recommendations.metadata` 에 기록.

---

## 5. 부서 간 정규화 알고리즘

`services/scoreNormalizer.js::normalize()` 가 raw KPI 달성률을 부서·직급 보정 점수로 변환한다.

### 5.1 알고리즘

```
1) deptGradeAvg = AVG(achievement_rate) WHERE department_id=D AND job_grade_id=G AND employee_id != self
2) companyAvg   = AVG(achievement_rate) WHERE employee_id != self
3) normalized   = raw * (companyAvg / deptGradeAvg)
```

- 평균이 높은 부서·직급에 속한 직원은 normalized < raw (난이도 낮은 그룹의 운을 제거)
- 평균이 낮은 부서·직급에 속한 직원은 normalized > raw

### 5.2 표본 부족 시 폴백

| 표본 수 | 처리 |
|---------|------|
| 부서+직급 ≥ 5 | `method=DEPT_GRADE` (정상 정규화) |
| 부서+직급 < 5, 부서만 ≥ 5 | `method=DEPT_ONLY` (직급 무시, 부서만 보정) |
| 둘 다 < 5 | `method=RAW_FALLBACK` (raw 그대로, `low_confidence=true`) |

- 정규화 결과는 evaluationDrafter 의 입력 `normalized_score` 로 전달된다.
- `low_confidence=true` 이면 Claude 응답의 confidence 가 자동으로 낮게 산정되도록 caution 에 표본 정보를 함께 전달한다.

### 5.3 모니터링 포인트

- `GET /api/v1/performance/stats` 의 `by_department[]` 응답으로 부서별 등급 분포 편차를 추적
- 특정 부서의 평균 등급이 다른 부서 대비 ±1 단계 이상 치우치면 운영팀이 정규화 파라미터를 재검토

---

## 6. `ai_recommendations` 연동 (module_type = 'PERFORMANCE')

### 6.1 저장 흐름

```
generateDraft (controller)
  → evaluations 행 생성/업데이트 (kpi_data, peer_feedback, ai_draft_grade, ai_draft_comment)
  → recommendationStore.create({
      module_type: 'PERFORMANCE',
      target_id: <evaluation.id>,                    -- evaluations.id 를 참조
      recommendation_json: <Claude 응답 5-필드 JSON>,
      confidence_score: <0~1>,
      metadata: { model, input_tokens, output_tokens, latency_ms, stop_reason },
      status: 'PENDING'
    })
  → notify({ urgency: 'DAILY', moduleType: 'PERFORMANCE', recipientId: evaluatorId, ... })
```

### 6.2 `recommendation_json` 구조 (PERFORMANCE 특화)

```json
{
  "recommendation": {
    "grade": "A",
    "draft_comment": "...",
    "strengths": ["..."],
    "development_areas": ["..."],
    "growth_vs_previous": "...",
    "key_metrics": {
      "normalized_score": 1.08,
      "kpi_overall_rate": 1.05,
      "attendance_rate": 0.98
    }
  },
  "confidence": 0.86,
  "reasoning": "...",
  "key_factors": ["..."],
  "caution": null
}
```

### 6.3 승인 후 후속 액션

- HR 담당자가 ApprovalCard 에서 결정 → 공통 `recordApproval()` 호출 → `approval_history` 기록
- `APPROVED` / `MODIFIED` 인 경우 본 모듈의 `Evaluation.finalize(id, { final_grade, final_comment })` 가 호출되어
  `evaluations.final_grade`, `final_comment`, `finalized_at` 갱신
- `MODIFIED` 시 수정 내용은 `approval_history.modified_content` 와 `evaluations.final_*` 둘 다에 기록

### 6.4 일관성 / 편향성 모니터링

- `GET /api/v1/performance/stats` 에서 다음 지표를 일일/주간 리포트로 발송
  - `grade_match_rate` (AI vs 최종 일치율) — 목표 ≥ 0.75
  - `two_grade_gap_alerts` — 2등급 이상 차이난 건 즉시 검토 알림
  - `avg_confidence` — 0.7 미만 비율이 25% 초과 시 프롬프트 재검토
  - `by_department[]` — 부서별 일치율·신뢰도로 정규화 효과 추적

---

## 7. 모듈 간 통신 / 책임 경계 요약

| 상대 모듈 | 인터페이스 | 본 모듈의 책임 |
|-----------|-----------|----------------|
| `ai-retention-dev` (이직예측) | `kpi_records` 테이블 스키마 + `getKpiTrend(employeeId, N)` 헬퍼 | 컬럼 계약 유지, 트렌드 헬퍼 함수 공개 |
| `ai-recruitment-dev` (채용) | 신규 입사자의 초기 KPI 기록 형식 협의 | `kpi_records` 행 생성 시점·초기치 표준 제공 |
| `ai-workflow-dev` (승인 UI) | `recommendation_json` 구조 + ApprovalCard children 슬롯 | view-model 가공(`Evaluation.enrichForReview`) |
| 공통 인프라 | `callClaude()`, `recommendationStore`, `notify()`, `recordApproval()` | 표준 함수만 사용, 본 모듈은 도메인 로직만 담당 |

---

## 8. 에러 처리 정책

| 케이스 | 응답 | 후속 처리 |
|--------|------|-----------|
| 입력 검증 실패 | 400 `INVALID_REQUEST` | 클라이언트 수정 후 재호출 |
| 직원 미존재 | 404 (dataAggregator 에서 예외) | 운영팀 알림 |
| 데이터 부족 (KPI<1 또는 피드백<1) | 422 `INSUFFICIENT_DATA` | 수동 평가 대기열 등록 |
| Claude 응답 JSON 파싱 실패 | 공통 `callClaude` 1회 자동 재시도 후 실패 시 500 | metadata 에 실패 사유 기록, 담당자 알림 |
| Claude 응답 등급 enum 위반 | 정상 응답에 caution 추가 + confidence 강등 (0.5 이하) | UI 에서 "신중 검토" 경고 표시 |
| AI 초안 vs 최종 결과 2등급 이상 차이 | 통계에 `two_grade_gap_alerts` 카운트 + 운영팀 검토 알림 | 프롬프트 개선 사이클 트리거 |

---

## 9. 파일 위치 매핑

| 파일 | 절대 경로 |
|------|-----------|
| 라우터 | `C:\dev3\HarnessTest\src\modules\performance\routes\performance.js` |
| 컨트롤러 | `C:\dev3\HarnessTest\src\modules\performance\controllers\performanceController.js` |
| 데이터 집계 | `C:\dev3\HarnessTest\src\modules\performance\services\dataAggregator.js` |
| 피드백 요약 | `C:\dev3\HarnessTest\src\modules\performance\services\feedbackSummarizer.js` |
| 평가 초안 생성 | `C:\dev3\HarnessTest\src\modules\performance\services\evaluationDrafter.js` |
| 부서 정규화 | `C:\dev3\HarnessTest\src\modules\performance\services\scoreNormalizer.js` |
| Evaluation 모델 | `C:\dev3\HarnessTest\src\modules\performance\models\Evaluation.js` |
