# 01. AI 인사시스템 전체 아키텍처

## 1. 시스템 개요 및 목표

### 1.1 비전
AI가 HR 업무의 반복적·분석적 작업을 자동화하고, HR 담당자는 최종 의사결정과 관계적·전략적 업무에 집중할 수 있도록 한다. **모든 AI 추천은 HR 담당자의 승인을 거쳐 확정된다 (Human-in-the-loop).**

### 1.2 자동화 대상 4개 업무 영역
| 모듈 | 목적 | 주요 자동화 작업 |
|------|------|-------------------|
| 채용 (Recruitment) | 지원자 서류 스크리닝 | 이력서 분석, JD 매칭, 적합도 스코어링 |
| 성과평가 (Performance) | 평가 초안 생성 | KPI 데이터 종합, 등급 추천, 피드백 문장 초안 |
| 이직예측 (Retention) | 이직 위험 조기 감지 | 행동 패턴 분석, 위험도 산정, 리텐션 액션 추천 |
| 온보딩 (Onboarding) | 맞춤 커리큘럼 | 직무·역량 기반 학습 경로, Q&A 챗봇 |

### 1.3 핵심 설계 원칙
1. **Human-in-the-loop**: AI는 추천만 하고, HR 담당자가 승인/수정/거부
2. **단일 추천 테이블**: 4개 모듈의 모든 AI 결정을 `ai_recommendations` 단일 테이블로 통합 관리 → 감사·분석 용이
3. **공통 컴포넌트 우선**: ApprovalCard·알림·신뢰도 위젯 등 재사용 가능한 공통 UI로 구현
4. **신뢰도 투명화**: 모든 AI 추천에 `confidence` 점수를 함께 제공하며 0.7 미만이면 경고 표시
5. **편향성 모니터링**: AI 추천 결과를 부서·연차·성별 등으로 집계해 편향 지표를 별도 대시보드에서 추적

---

## 2. 모듈 구조도

```
┌────────────────────────────────────────────────────────────────────┐
│                     HR Manager Dashboard (React 18)                  │
│  ┌─────────────┬─────────────┬─────────────┬─────────────────────┐ │
│  │  채용 승인  │  성과 검토  │  이직 알림  │  온보딩 현황         │ │
│  └─────────────┴─────────────┴─────────────┴─────────────────────┘ │
│       공통 UI: ApprovalCard │ ConfidenceWidget │ NotificationBell    │
└────────────────────────────────────┬───────────────────────────────┘
                                     │ REST API (JSON, JWT 인증)
┌────────────────────────────────────▼───────────────────────────────┐
│                 Node.js API Gateway (Express)                       │
│  /api/recruitment   /api/performance   /api/retention   /api/onboarding │
│  /api/recommendations  /api/approvals  /api/notifications           │
└──┬──────────────┬──────────────┬──────────────┬────────────────────┘
   │              │              │              │
┌──▼─────┐  ┌────▼────┐  ┌─────▼────┐  ┌──────▼─────┐
│ 채용   │  │ 성과    │  │ 이직예측 │  │ 온보딩      │
│ 서비스 │  │ 서비스  │  │ 서비스   │  │ 서비스      │
└──┬─────┘  └────┬────┘  └─────┬────┘  └──────┬─────┘
   └─────────────┴──────────────┴──────────────┘
                          │
        ┌─────────────────┼─────────────────┐
        │                 │                 │
┌───────▼────────┐  ┌─────▼──────┐  ┌──────▼──────────┐
│ PostgreSQL     │  │ Claude API │  │ 공통 워크플로우  │
│ (영속 저장)    │  │ (AI 추론)  │  │ - 승인 워크플로우 │
│ - employees    │  │ claude-    │  │ - 알림 워크플로우 │
│ - ai_recom...  │  │ opus-4-7   │  │ - 감사 추적       │
│ - approvals    │  │            │  │                  │
└────────────────┘  └────────────┘  └──────────────────┘
```

### 2.1 공통 워크플로우
모든 모듈이 동일하게 따르는 추천→승인→실행 흐름:

```
[입력 수집] → [Claude API 호출] → [ai_recommendations 저장 (status=PENDING)]
   → [알림 발송] → [HR 담당자 검토 (ApprovalCard)] 
   → [APPROVED/MODIFIED/REJECTED] → [approval_history 기록]
   → [모듈별 후속 액션 실행]
```

---

## 3. 기술 스택별 역할

### 3.1 React 18 — HR 대시보드 (Frontend)
- **역할**: HR 담당자가 AI 추천을 검토·승인하는 단일 SPA
- **주요 페이지**:
  - `/recruitment/queue` — 채용 추천 대기열
  - `/performance/drafts` — 성과 평가 초안 목록
  - `/retention/alerts` — 이직 위험 알림 보드
  - `/onboarding/plans` — 온보딩 커리큘럼 검토
- **공통 컴포넌트**: `ApprovalCard`, `ConfidenceWidget`, `NotificationBell`, `AuditTrailViewer`
- **상태 관리**: React Query (서버 상태) + Zustand (UI 상태)
- **인증**: JWT 토큰 기반, RBAC (HR Manager / HR Admin / Viewer)

### 3.2 Node.js (Express) — API Gateway + 모듈 서비스 (Backend)
- **API Gateway 책임**:
  - 라우팅 (`/api/{module}/...`)
  - 인증·인가 미들웨어 (JWT 검증, 역할 체크)
  - Rate limiting (Claude API 호출 보호)
  - 요청·응답 로깅 (감사 추적)
- **모듈별 서비스 (단일 monorepo 내 서비스 분리)**:
  - `recruitment-service` — 이력서 파싱 + Claude 호출 + 후보자 관리
  - `performance-service` — KPI 데이터 집계 + 평가 초안 생성
  - `retention-service` — 행동 데이터 ETL + 위험도 계산
  - `onboarding-service` — 커리큘럼 생성 + Q&A 챗봇 엔드포인트
- **공통 라이브러리**:
  - `claude-client` — `callClaude()` 표준 호출 함수
  - `recommendation-store` — `ai_recommendations` CRUD
  - `notification-service` — 이메일·인앱 알림 디스패처
  - `audit-logger` — 모든 승인/수정/거부 액션 기록

### 3.3 PostgreSQL — 데이터 저장
- **역할**: 모든 영속 데이터의 단일 진실 공급원 (Single Source of Truth)
- **핵심 테이블 그룹**:
  - 직원 마스터: `employees`, `departments`, `job_grades`
  - 공통 추천·승인: `ai_recommendations`, `approval_history`
  - 모듈별: `applications`, `evaluations`, `risk_records`, `onboarding_plans`
- **특징**:
  - `ai_recommendations.recommendation_json` 은 JSONB 컬럼 → 모듈별 다양한 구조 수용
  - 모든 테이블에 `created_at`, `updated_at` 자동 갱신
  - 외래키와 CHECK 제약조건으로 데이터 무결성 보장

### 3.4 Claude API (Anthropic) — AI 추론
- **모델**: `claude-opus-4-7` (모든 모듈 공통)
- **역할**: 텍스트 이해·생성이 필요한 모든 AI 작업을 처리
  - 채용: 이력서 텍스트 분석 + JD와의 의미적 매칭
  - 성과: 정량 KPI + 정성 피드백을 종합한 평가문 작성
  - 이직: 다차원 행동 데이터를 위험 시그널로 해석
  - 온보딩: 직무·역량 기반 맞춤 학습 경로 생성
- **호출 패턴**: 공통 `callClaude(systemPrompt, userContent, options)` 함수
- **응답 표준화**: 모든 응답은 JSON으로 `recommendation`, `confidence`, `reasoning`, `key_factors`, `caution` 필드 포함
- **안전장치**: 
  - Prompt에 "사실에 근거한 추천만, 확신이 없으면 confidence를 낮추라" 명시
  - 응답 JSON 파싱 실패 시 자동 1회 재시도
  - 호출 비용·토큰 사용량을 `ai_recommendations.metadata` 에 기록

---

## 4. Human-in-the-loop 흐름

### 4.1 표준 7단계 흐름
```
①데이터 수집 → ②Claude 호출 → ③추천 저장 → ④담당자 알림
   → ⑤검토(ApprovalCard) → ⑥결정(승인/수정/거부) → ⑦후속 액션 + 감사 기록
```

### 4.2 단계별 상세
| 단계 | 주체 | 산출물 | 저장 위치 |
|------|------|--------|----------|
| ① 데이터 수집 | 모듈 서비스 | 입력 데이터 (이력서, KPI, 행동 로그 등) | 모듈별 테이블 |
| ② Claude 호출 | `callClaude()` | AI 응답 JSON | (메모리) |
| ③ 추천 저장 | `recommendation-store` | `status=PENDING` 레코드 | `ai_recommendations` |
| ④ 알림 발송 | `notification-service` | 인앱 + 이메일 (긴급도별) | `notifications` 테이블 |
| ⑤ 검토 | HR 담당자 (React) | ApprovalCard 표시 | - |
| ⑥ 결정 | HR 담당자 | APPROVED / MODIFIED / REJECTED + 사유 | `ai_recommendations` 갱신 |
| ⑦ 후속 액션 | 모듈 서비스 | 채용 진행 / 평가 확정 / 리텐션 미팅 / 온보딩 시작 | 모듈별 테이블 + `approval_history` |

### 4.3 결정 유형별 처리
- **APPROVED (승인)**: AI 추천 그대로 실행. `approval_history` 에 `action=APPROVED` 기록.
- **MODIFIED (수정 후 승인)**: 담당자가 수정한 내용을 `modified_content` 로 저장 → 실제 실행은 수정된 내용으로. AI 학습 신호로 활용.
- **REJECTED (거부)**: 후속 액션 미실행. `reason` 필수 입력. 거부율이 높은 경우 프롬프트 개선 트리거.

### 4.4 신뢰도에 따른 UI 차등
- `confidence >= 0.9`: 녹색 표시, "원클릭 승인" 강조
- `0.7 <= confidence < 0.9`: 노란색 표시, 표준 검토
- `confidence < 0.7`: 빨간색 경고, "신중 검토 필요" 배너 + `caution` 메시지 강조

### 4.5 편향성·공정성 안전장치
- AI 추천 결과를 부서/연차/성별로 집계하는 별도 대시보드 (`/admin/fairness`)
- 거부율이 특정 그룹에서 비정상적으로 높으면 자동 알림
- 모든 추천에 `key_factors` 를 표시해 결정 근거 투명화

### 4.6 단계적 도입 계획
1. **Phase 1**: 채용 모듈 단독 출시 (가장 입력·출력이 명확)
2. **Phase 2**: 온보딩 추가 (생성 작업 중심으로 위험 낮음)
3. **Phase 3**: 성과평가 추가 (민감도 높음 → 충분한 거버넌스 후)
4. **Phase 4**: 이직예측 추가 (가장 민감 → 편향성 검증 완료 후)
