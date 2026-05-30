# 01. 공통 데이터 스키마

4개 AI 모듈(채용·성과평가·이직예측·온보딩)이 공유하는 PostgreSQL 스키마. 모든 AI 추천은 `ai_recommendations` 단일 테이블에 모이며, 모듈별 후속 데이터는 자체 테이블에서 관리한다.

---

## 1. 공통 ENUM 및 도메인 타입

```sql
-- 모듈 유형
CREATE TYPE module_type_enum AS ENUM (
  'RECRUITMENT',
  'PERFORMANCE',
  'RETENTION',
  'ONBOARDING'
);

-- 추천 처리 상태
CREATE TYPE recommendation_status_enum AS ENUM (
  'PENDING',    -- AI 추천 생성 후 검토 대기
  'APPROVED',   -- 담당자가 그대로 승인
  'MODIFIED',   -- 담당자가 수정 후 승인
  'REJECTED'    -- 담당자가 거부
);

-- 승인 액션 유형 (감사 추적용)
CREATE TYPE approval_action_enum AS ENUM (
  'APPROVED',
  'MODIFIED',
  'REJECTED',
  'REASSIGNED'  -- 다른 담당자에게 재할당
);

-- 직원 상태
CREATE TYPE employee_status_enum AS ENUM (
  'ACTIVE',
  'ONBOARDING',
  'ON_LEAVE',
  'RESIGNED'
);
```

---

## 2. 직원 마스터 테이블 (4개 모듈 공통 참조)

```sql
-- 부서
CREATE TABLE departments (
  id            SERIAL       PRIMARY KEY,
  name          VARCHAR(100) NOT NULL UNIQUE,
  parent_id     INT          REFERENCES departments(id),
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- 직급
CREATE TABLE job_grades (
  id            SERIAL       PRIMARY KEY,
  code          VARCHAR(20)  NOT NULL UNIQUE,    -- e.g. 'L3', 'M2'
  name          VARCHAR(100) NOT NULL,
  level         INT          NOT NULL CHECK (level > 0)
);

-- 직원 기본 정보 (모든 모듈이 참조)
CREATE TABLE employees (
  id              BIGSERIAL              PRIMARY KEY,
  employee_no     VARCHAR(20)            NOT NULL UNIQUE,
  name            VARCHAR(100)           NOT NULL,
  email           VARCHAR(255)           NOT NULL UNIQUE,
  department_id   INT                    REFERENCES departments(id),
  job_grade_id    INT                    REFERENCES job_grades(id),
  hire_date       DATE                   NOT NULL,
  status          employee_status_enum   NOT NULL DEFAULT 'ACTIVE',
  manager_id      BIGINT                 REFERENCES employees(id),
  created_at      TIMESTAMPTZ            NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ            NOT NULL DEFAULT now()
);

CREATE INDEX idx_employees_department ON employees(department_id);
CREATE INDEX idx_employees_manager    ON employees(manager_id);
CREATE INDEX idx_employees_status     ON employees(status);
```

---

## 3. AI 추천 통합 테이블 (모든 모듈 공통)

모든 AI 결정은 이 테이블에 저장된다. 모듈별 다양한 구조는 `recommendation_json` (JSONB) 으로 수용한다.

```sql
CREATE TABLE ai_recommendations (
  id                    BIGSERIAL                     PRIMARY KEY,
  module_type           module_type_enum              NOT NULL,
  
  -- 추천 대상 식별 (모듈별로 의미가 다름)
  -- RECRUITMENT: applications.id
  -- PERFORMANCE: evaluations.id
  -- RETENTION:   employees.id
  -- ONBOARDING:  onboarding_plans.id
  target_id             BIGINT                        NOT NULL,
  
  -- AI 응답 (Claude API 표준 JSON 구조)
  -- { recommendation, confidence, reasoning, key_factors[], caution }
  recommendation_json   JSONB                         NOT NULL,
  
  -- 신뢰도 (recommendation_json.confidence 와 동일하지만 인덱싱/필터링용 컬럼 분리)
  confidence_score      NUMERIC(4,3)                  NOT NULL
                        CHECK (confidence_score >= 0 AND confidence_score <= 1),
  
  -- 처리 상태
  status                recommendation_status_enum    NOT NULL DEFAULT 'PENDING',
  
  -- Claude API 호출 메타데이터 (모델, 토큰, 비용 등)
  metadata              JSONB                         NOT NULL DEFAULT '{}'::jsonb,
  
  -- 검토 정보
  reviewed_by           BIGINT                        REFERENCES employees(id),
  reviewed_at           TIMESTAMPTZ,
  review_note           TEXT,
  
  created_at            TIMESTAMPTZ                   NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ                   NOT NULL DEFAULT now(),
  
  -- 검토되었다면 reviewed_by/reviewed_at 둘 다 채워져야 함
  CONSTRAINT chk_reviewed_consistency CHECK (
    (status = 'PENDING' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR
    (status <> 'PENDING' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  )
);

CREATE INDEX idx_recs_module_status   ON ai_recommendations(module_type, status);
CREATE INDEX idx_recs_target          ON ai_recommendations(module_type, target_id);
CREATE INDEX idx_recs_confidence      ON ai_recommendations(confidence_score);
CREATE INDEX idx_recs_created         ON ai_recommendations(created_at DESC);
CREATE INDEX idx_recs_json_gin        ON ai_recommendations USING GIN (recommendation_json);
```

---

## 4. 승인 감사 추적 테이블

모든 승인/수정/거부 액션을 영구 기록한다 (규제·감사 대응).

```sql
CREATE TABLE approval_history (
  id                  BIGSERIAL                PRIMARY KEY,
  recommendation_id   BIGINT                   NOT NULL
                      REFERENCES ai_recommendations(id) ON DELETE RESTRICT,
  
  action              approval_action_enum     NOT NULL,
  
  -- AI 원본 추천 (당시 시점 스냅샷)
  original_content    JSONB                    NOT NULL,
  
  -- 담당자가 수정한 내용 (action = 'MODIFIED' 일 때만)
  modified_content    JSONB,
  
  -- 거부·수정 사유 (REJECTED·MODIFIED 시 필수)
  reason              TEXT,
  
  actor_id            BIGINT                   NOT NULL REFERENCES employees(id),
  created_at          TIMESTAMPTZ              NOT NULL DEFAULT now(),
  
  CONSTRAINT chk_modified_requires_content CHECK (
    (action <> 'MODIFIED') OR (modified_content IS NOT NULL)
  ),
  CONSTRAINT chk_rejected_requires_reason CHECK (
    (action <> 'REJECTED') OR (reason IS NOT NULL AND length(reason) > 0)
  )
);

CREATE INDEX idx_appr_hist_rec    ON approval_history(recommendation_id);
CREATE INDEX idx_appr_hist_actor  ON approval_history(actor_id, created_at DESC);
CREATE INDEX idx_appr_hist_action ON approval_history(action, created_at DESC);
```

---

## 5. 모듈별 추가 테이블

### 5.1 채용 (RECRUITMENT) — `applications`

```sql
CREATE TYPE application_status_enum AS ENUM (
  'RECEIVED',           -- 접수
  'AI_SCREENING',       -- AI 분석 중
  'PENDING_REVIEW',     -- HR 검토 대기
  'INTERVIEW',          -- 면접 단계
  'OFFER',              -- 오퍼
  'HIRED',              -- 채용 확정
  'REJECTED'            -- 불합격
);

CREATE TABLE applications (
  id                  BIGSERIAL                  PRIMARY KEY,
  candidate_name      VARCHAR(100)               NOT NULL,
  candidate_email     VARCHAR(255)               NOT NULL,
  candidate_phone     VARCHAR(50),
  
  -- 지원 직무
  job_posting_id      BIGINT                     NOT NULL,
  job_title           VARCHAR(200)               NOT NULL,
  
  -- 이력서 데이터
  resume_text         TEXT                       NOT NULL,
  resume_file_url     TEXT,
  
  -- 채용 공고 (Job Description)
  jd_snapshot         TEXT                       NOT NULL,
  
  -- AI 스코어 (ai_recommendations 참조 외에 인덱싱용 별도 컬럼)
  fit_score           NUMERIC(5,2)               CHECK (fit_score >= 0 AND fit_score <= 100),
  
  status              application_status_enum    NOT NULL DEFAULT 'RECEIVED',
  
  created_at          TIMESTAMPTZ                NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ                NOT NULL DEFAULT now()
);

CREATE INDEX idx_applications_status     ON applications(status);
CREATE INDEX idx_applications_job        ON applications(job_posting_id);
CREATE INDEX idx_applications_fit_score  ON applications(fit_score DESC);
```

### 5.2 성과평가 (PERFORMANCE) — `evaluations`

```sql
CREATE TYPE evaluation_period_enum AS ENUM ('H1', 'H2', 'Q1', 'Q2', 'Q3', 'Q4', 'ANNUAL');
CREATE TYPE evaluation_grade_enum  AS ENUM ('S', 'A', 'B', 'C', 'D');

CREATE TABLE evaluations (
  id                    BIGSERIAL                   PRIMARY KEY,
  employee_id           BIGINT                      NOT NULL REFERENCES employees(id),
  evaluator_id          BIGINT                      NOT NULL REFERENCES employees(id),
  
  period_year           INT                         NOT NULL,
  period_type           evaluation_period_enum      NOT NULL,
  
  -- 입력 데이터 스냅샷
  kpi_data              JSONB                       NOT NULL,            -- {goal_id, target, achieved, weight}[]
  peer_feedback         JSONB                       NOT NULL DEFAULT '[]'::jsonb,
  self_assessment       TEXT,
  
  -- AI 초안 (ai_recommendations.recommendation_json 에서 가져온 사본)
  ai_draft_grade        evaluation_grade_enum,
  ai_draft_comment      TEXT,
  
  -- 최종 확정값 (담당자 승인 후)
  final_grade           evaluation_grade_enum,
  final_comment         TEXT,
  finalized_at          TIMESTAMPTZ,
  
  created_at            TIMESTAMPTZ                 NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ                 NOT NULL DEFAULT now(),
  
  UNIQUE (employee_id, period_year, period_type)
);

CREATE INDEX idx_evaluations_employee  ON evaluations(employee_id);
CREATE INDEX idx_evaluations_period    ON evaluations(period_year, period_type);
CREATE INDEX idx_evaluations_final     ON evaluations(final_grade);
```

### 5.3 이직예측 (RETENTION) — `risk_records`

```sql
CREATE TYPE risk_level_enum AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

CREATE TABLE risk_records (
  id                  BIGSERIAL              PRIMARY KEY,
  employee_id         BIGINT                 NOT NULL REFERENCES employees(id),
  
  -- 위험도 산정 시점
  evaluated_at        TIMESTAMPTZ            NOT NULL DEFAULT now(),
  
  -- 행동 패턴 시그널 (입력 데이터 스냅샷)
  -- 예: { overtime_trend, leave_pattern, engagement_score, internal_post_views, ... }
  behavior_signals    JSONB                  NOT NULL,
  
  -- AI 산정 위험도
  risk_score          NUMERIC(4,3)           NOT NULL
                      CHECK (risk_score >= 0 AND risk_score <= 1),
  risk_level          risk_level_enum        NOT NULL,
  
  -- AI 추천 액션 (ai_recommendations 와 연동)
  recommended_actions JSONB                  NOT NULL DEFAULT '[]'::jsonb,
  
  -- 실제 실행한 액션
  taken_actions       JSONB                  NOT NULL DEFAULT '[]'::jsonb,
  
  -- 사후 결과 (3-6개월 후 업데이트)
  outcome             VARCHAR(50),  -- 'RETAINED' / 'RESIGNED' / 'IN_PROGRESS'
  outcome_observed_at TIMESTAMPTZ,
  
  created_at          TIMESTAMPTZ            NOT NULL DEFAULT now()
);

CREATE INDEX idx_risk_employee    ON risk_records(employee_id, evaluated_at DESC);
CREATE INDEX idx_risk_level       ON risk_records(risk_level, evaluated_at DESC);
CREATE INDEX idx_risk_score       ON risk_records(risk_score DESC);
```

### 5.4 온보딩 (ONBOARDING) — `onboarding_plans`

```sql
CREATE TYPE onboarding_status_enum AS ENUM (
  'DRAFT',         -- AI 생성 직후, 검토 전
  'ACTIVE',        -- 승인되어 진행 중
  'COMPLETED',     -- 완료
  'CANCELLED'
);

CREATE TABLE onboarding_plans (
  id                  BIGSERIAL                 PRIMARY KEY,
  employee_id         BIGINT                    NOT NULL REFERENCES employees(id),
  
  -- 입력 데이터
  job_profile         JSONB                     NOT NULL,    -- 직무 정보, 요구 역량
  skill_assessment    JSONB                     NOT NULL,    -- 신규 입사자 사전 역량 평가
  
  -- AI 생성 커리큘럼
  -- [{ week, title, modules:[{name, type:LECTURE/TASK/MEETING, duration_hours, resource_url}], goals }]
  curriculum          JSONB                     NOT NULL,
  
  -- 진행 상황
  status              onboarding_status_enum    NOT NULL DEFAULT 'DRAFT',
  progress_percent    NUMERIC(5,2)              NOT NULL DEFAULT 0
                      CHECK (progress_percent >= 0 AND progress_percent <= 100),
  
  start_date          DATE,
  target_end_date     DATE,
  actual_end_date     DATE,
  
  -- Q&A 챗봇 사용 통계
  qa_interaction_count INT                      NOT NULL DEFAULT 0,
  
  created_at          TIMESTAMPTZ               NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ               NOT NULL DEFAULT now()
);

CREATE INDEX idx_onboarding_employee ON onboarding_plans(employee_id);
CREATE INDEX idx_onboarding_status   ON onboarding_plans(status);

-- Q&A 챗봇 대화 로그 (감사·개선용)
CREATE TABLE onboarding_qa_logs (
  id                  BIGSERIAL                 PRIMARY KEY,
  onboarding_plan_id  BIGINT                    NOT NULL REFERENCES onboarding_plans(id),
  question            TEXT                      NOT NULL,
  ai_answer           TEXT                      NOT NULL,
  confidence          NUMERIC(4,3)              NOT NULL,
  escalated_to_human  BOOLEAN                   NOT NULL DEFAULT false,
  created_at          TIMESTAMPTZ               NOT NULL DEFAULT now()
);

CREATE INDEX idx_qa_logs_plan ON onboarding_qa_logs(onboarding_plan_id, created_at DESC);
```

---

## 6. 트리거: updated_at 자동 갱신

```sql
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 각 테이블에 적용
CREATE TRIGGER trg_employees_updated         BEFORE UPDATE ON employees
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_recs_updated              BEFORE UPDATE ON ai_recommendations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_applications_updated      BEFORE UPDATE ON applications
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_evaluations_updated       BEFORE UPDATE ON evaluations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_onboarding_plans_updated  BEFORE UPDATE ON onboarding_plans
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
```

---

## 7. 테이블 관계 요약

```
employees ─┬─< evaluations
           ├─< risk_records
           ├─< onboarding_plans ──< onboarding_qa_logs
           └─< approval_history (as actor)
                      ▲
                      │
ai_recommendations ───┘
        │
        └── target_id ──> applications / evaluations / risk_records / onboarding_plans
                          (module_type 으로 어느 테이블인지 분기)
```

이 스키마는 4개 모듈 개발자가 동일하게 따라야 할 데이터 계약(Data Contract)이다. 모듈별 추가 컬럼이 필요하면 `recommendation_json` 또는 모듈 테이블의 JSONB 컬럼을 활용하고, 핵심 컬럼 변경은 별도 마이그레이션 검토를 거친다.
