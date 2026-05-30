# 01. 공통 컴포넌트 명세

4개 AI 모듈이 공유하는 재사용 가능 컴포넌트. 모든 모듈 개발자는 새로 만들지 말고 이 명세를 따른다.

---

## 1. ApprovalCard (React) — AI 추천 승인 카드

4개 모듈 모두 동일한 카드 컴포넌트로 AI 추천을 표시·승인한다. 모듈별 차이는 `moduleType` prop과 자식 슬롯으로 흡수한다.

### 1.1 컴포넌트 인터페이스 (TypeScript)
```typescript
// packages/ui-common/src/ApprovalCard/types.ts

export type ModuleType = 'RECRUITMENT' | 'PERFORMANCE' | 'RETENTION' | 'ONBOARDING';

export type ApprovalDecision = 'APPROVED' | 'MODIFIED' | 'REJECTED';

export interface AIRecommendation {
  recommendation: any;          // 모듈별 객체 또는 문자열
  confidence: number;           // 0.0 ~ 1.0
  reasoning: string;
  key_factors: string[];
  caution?: string | null;
}

export interface ApprovalCardProps {
  // 식별 정보
  recommendationId: number;
  moduleType: ModuleType;
  title: string;                // 예: "채용 서류 검토 - 홍길동"
  subtitle?: string;            // 예: "Frontend Developer L3"
  
  // AI 추천 데이터
  recommendation: AIRecommendation;
  
  // 추천 대상 메타 (모듈별)
  targetSummary: {
    icon?: React.ReactNode;
    label: string;              // 예: "후보자", "직원", "신입사원"
    name: string;               // 예: "홍길동"
    avatarUrl?: string;
  };
  
  // 모듈별 본문 슬롯 (이력서 미리보기, KPI 차트 등)
  children?: React.ReactNode;
  
  // 액션 콜백
  onApprove:  (note?: string) => Promise<void>;
  onModify:   (modifiedContent: any, reason: string) => Promise<void>;
  onReject:   (reason: string) => Promise<void>;
  
  // 옵션
  readOnly?: boolean;           // 이미 처리된 추천 조회 모드
  reviewerName?: string;        // readOnly 시 표시
  reviewedAt?: string;          // readOnly 시 표시
}
```

### 1.2 표시 정보 (시각적 레이아웃)
```
┌────────────────────────────────────────────────────────────┐
│ [모듈아이콘]  채용 서류 검토                    [상태배지]  │  ← 헤더
│              Frontend Developer L3                          │
├────────────────────────────────────────────────────────────┤
│ 후보자: 홍길동 (avatar)         신뢰도: ●●●●○ 0.85         │  ← 대상 + 신뢰도
├────────────────────────────────────────────────────────────┤
│ ⚠ 이 추천은 신뢰도가 낮습니다. (confidence < 0.7 일 때만)   │  ← 경고 배너
├────────────────────────────────────────────────────────────┤
│ AI 추천: 합격 (적합도 87/100)                               │  ← recommendation
│                                                            │
│ 근거: 요구 역량 중 90% 충족. React 5년 경력, Node.js 3년.   │  ← reasoning
│                                                            │
│ 핵심 요인:                                                  │  ← key_factors
│  • React 18 실무 경험 (5년)                                 │
│  • Node.js 백엔드 경험 (3년)                                │
│  • TypeScript 숙련도                                        │
│                                                            │
│ 주의: 클라우드(Kubernetes) 경험은 부족함.                   │  ← caution (있을 때)
├────────────────────────────────────────────────────────────┤
│ [모듈별 본문 — children prop]                               │  ← 이력서/차트 등
│                                                            │
├────────────────────────────────────────────────────────────┤
│              [승인] [수정 후 승인] [거부]                   │  ← 액션 버튼
└────────────────────────────────────────────────────────────┘
```

### 1.3 액션 버튼 동작
| 버튼 | 트리거 | 동작 |
|------|--------|------|
| **승인** | `onApprove(note?)` | 추천을 그대로 적용. 선택적으로 메모 입력 가능. `status=APPROVED` |
| **수정 후 승인** | `onModify(modifiedContent, reason)` | 모듈별 수정 폼 모달 오픈 → 수정 내용 + 사유 입력. `status=MODIFIED` |
| **거부** | `onReject(reason)` | 거부 사유 입력 모달 (필수). `status=REJECTED` |

### 1.4 사용 예시 (채용 모듈)
```jsx
<ApprovalCard
  recommendationId={rec.id}
  moduleType="RECRUITMENT"
  title="채용 서류 검토"
  subtitle="Frontend Developer L3"
  recommendation={rec.recommendation_json}
  targetSummary={{ label: '후보자', name: candidate.name, avatarUrl: candidate.avatar }}
  onApprove={(note) => api.approveRecommendation(rec.id, note)}
  onModify={(content, reason) => api.modifyRecommendation(rec.id, content, reason)}
  onReject={(reason) => api.rejectRecommendation(rec.id, reason)}
>
  <ResumePreview text={application.resume_text} />
  <SkillMatchChart matched={rec.recommendation.matched_skills} missing={rec.recommendation.missing_skills} />
</ApprovalCard>
```

### 1.5 모듈별 아이콘·색상 토큰
| 모듈 | 아이콘 | 강조 색상 |
|------|--------|-----------|
| RECRUITMENT | UserPlus | `--color-recruitment` (#3B82F6) |
| PERFORMANCE | TrendingUp | `--color-performance` (#10B981) |
| RETENTION | AlertTriangle | `--color-retention` (#F59E0B) |
| ONBOARDING | BookOpen | `--color-onboarding` (#8B5CF6) |

---

## 2. 알림 시스템

### 2.1 긴급도 채널 매트릭스
| 긴급도 | 채널 | 발송 시점 | 사용 모듈 예시 |
|--------|------|-----------|----------------|
| **IMMEDIATE** | 인앱 푸시 + 이메일 (즉시) | 이벤트 발생 즉시 | 이직 CRITICAL/HIGH 위험 발견, 채용 마감 임박 후보자 |
| **DAILY** | 인앱 + 이메일 (1일 1회 배치) | 매일 오전 09:00 | 채용 신규 추천, 성과평가 초안 완료, 신뢰도 0.7 미만 추천 누적 |
| **WEEKLY** | 인앱 + 이메일 (1주 1회 배치) | 매주 월요일 09:00 | 온보딩 진행 현황 리포트, 모듈별 추천·승인 통계, 편향성 지표 |

### 2.2 알림 데이터 모델
```sql
CREATE TYPE notification_urgency_enum AS ENUM ('IMMEDIATE', 'DAILY', 'WEEKLY');
CREATE TYPE notification_channel_enum AS ENUM ('IN_APP', 'EMAIL');

CREATE TABLE notifications (
  id                BIGSERIAL                       PRIMARY KEY,
  recipient_id      BIGINT                          NOT NULL REFERENCES employees(id),
  urgency           notification_urgency_enum       NOT NULL,
  channel           notification_channel_enum       NOT NULL,
  module_type       module_type_enum,
  
  title             VARCHAR(200)                    NOT NULL,
  body              TEXT                            NOT NULL,
  action_url        TEXT,                            -- 예: /recruitment/recommendations/123
  
  -- 연결된 추천 (있을 때)
  recommendation_id BIGINT                          REFERENCES ai_recommendations(id),
  
  scheduled_at      TIMESTAMPTZ                     NOT NULL DEFAULT now(),
  sent_at           TIMESTAMPTZ,
  read_at           TIMESTAMPTZ,                     -- 인앱 채널 전용
  
  created_at        TIMESTAMPTZ                     NOT NULL DEFAULT now()
);

CREATE INDEX idx_notif_recipient_unread ON notifications(recipient_id) WHERE read_at IS NULL;
CREATE INDEX idx_notif_scheduled        ON notifications(scheduled_at) WHERE sent_at IS NULL;
```

### 2.3 공통 알림 디스패처 인터페이스
```javascript
// packages/notification-service/src/dispatcher.js

/**
 * 모든 모듈이 사용하는 표준 알림 발송 함수.
 * @param {object} params
 * @param {number}   params.recipientId
 * @param {'IMMEDIATE'|'DAILY'|'WEEKLY'} params.urgency
 * @param {'RECRUITMENT'|'PERFORMANCE'|'RETENTION'|'ONBOARDING'} [params.moduleType]
 * @param {string}   params.title
 * @param {string}   params.body
 * @param {string}   [params.actionUrl]
 * @param {number}   [params.recommendationId]
 * @param {Array<'IN_APP'|'EMAIL'>} [params.channels=['IN_APP','EMAIL']]
 */
async function notify(params) {
  const channels = params.channels || ['IN_APP', 'EMAIL'];
  
  for (const channel of channels) {
    await db.notifications.insert({
      recipient_id: params.recipientId,
      urgency:      params.urgency,
      channel,
      module_type:  params.moduleType,
      title:        params.title,
      body:         params.body,
      action_url:   params.actionUrl,
      recommendation_id: params.recommendationId,
      scheduled_at: computeScheduledTime(params.urgency)
    });
  }
}

function computeScheduledTime(urgency) {
  switch (urgency) {
    case 'IMMEDIATE': return new Date();
    case 'DAILY':     return nextDailyBatchTime();     // 다음 09:00
    case 'WEEKLY':    return nextWeeklyBatchTime();    // 다음 월요일 09:00
  }
}
```

### 2.4 React `NotificationBell` 컴포넌트
- 헤더 우측 상단 종 아이콘 + 미읽음 개수 배지
- 클릭 시 드롭다운 패널 — `IMMEDIATE` 항목 우선, 이후 시간순
- 각 알림 클릭 시 `action_url` 로 이동 (해당 ApprovalCard 페이지)
- 읽음 처리는 클릭 즉시 `read_at` 업데이트
- 실시간 갱신: WebSocket 또는 30초 폴링

---

## 3. AI 신뢰도 표시 위젯 (`ConfidenceWidget`)

ApprovalCard 내부 및 목록 뷰에서 재사용. 신뢰도를 일관된 시각 언어로 표현한다.

### 3.1 컴포넌트 인터페이스
```typescript
export interface ConfidenceWidgetProps {
  score: number;                     // 0.0 ~ 1.0
  variant?: 'compact' | 'detailed';  // 목록용 / 상세용
  caution?: string | null;
  showLabel?: boolean;
}
```

### 3.2 신뢰도 수준별 시각 표현
| 구간 | 표시 형태 | 색상 (Tailwind) | 라벨 | 추가 표시 |
|------|-----------|----------------|------|-----------|
| `>= 0.9` | ●●●●● | `text-green-600` | "매우 높음" | "원클릭 승인 권장" |
| `0.8 ~ 0.9` | ●●●●○ | `text-green-500` | "높음" | - |
| `0.7 ~ 0.8` | ●●●○○ | `text-yellow-500` | "보통" | "근거 확인 권장" |
| `0.5 ~ 0.7` | ●●○○○ | `text-red-500` | **"낮음"** | **빨간 경고 배너** |
| `< 0.5` | ●○○○○ | `text-red-700` | **"매우 낮음"** | **자동 승인 차단 + 2인 검토 권장** |

### 3.3 표현 예시
```jsx
// Compact 모드 (목록)
<ConfidenceWidget score={0.85} variant="compact" />
// → ●●●●○ 0.85

// Detailed 모드 (상세 카드)
<ConfidenceWidget score={0.62} variant="detailed" caution="최근 데이터 부족" />
// →
// ┌──────────────────────────────────────────────┐
// │ 신뢰도: ●●○○○ 0.62 (낮음)                    │
// │ ⚠ 이 추천은 신뢰도가 낮습니다.                │
// │   주의: 최근 데이터 부족                      │
// │   신중히 검토하고 추가 정보를 확인하세요.     │
// └──────────────────────────────────────────────┘
```

### 3.4 접근성
- 색상에만 의존하지 않음 — ●○ 도트 + 숫자 + 텍스트 라벨 동시 표시
- `aria-label`: "신뢰도 0.62, 낮음, 신중 검토 필요"
- 색약자 대응: 도트 채움 개수로도 구분 가능

---

## 4. 감사 추적 공통 로직

### 4.1 감사 기록 원칙
- **모든** 추천 상태 변경 (`PENDING → APPROVED/MODIFIED/REJECTED`) 은 `approval_history` 에 기록
- 단일 트랜잭션 내에서 `ai_recommendations` 갱신과 `approval_history` 삽입을 동시 실행
- 기록은 **append-only** — 수정·삭제 불가 (RLS 정책으로 INSERT만 허용)
- 모든 감사 기록은 최소 7년 보관

### 4.2 공통 감사 헬퍼 함수
```javascript
// packages/audit-logger/src/recordApproval.js

/**
 * 추천 처리와 감사 기록을 트랜잭션으로 묶어 실행.
 * @param {object} params
 * @param {number}    params.recommendationId
 * @param {'APPROVED'|'MODIFIED'|'REJECTED'} params.action
 * @param {number}    params.actorId
 * @param {object}    [params.modifiedContent]   - action='MODIFIED' 시 필수
 * @param {string}    [params.reason]            - action='REJECTED' 또는 'MODIFIED' 시 필수
 */
async function recordApproval({ recommendationId, action, actorId, modifiedContent, reason }) {
  return db.transaction(async (trx) => {
    // 1) 원본 추천 조회 (스냅샷용)
    const rec = await trx('ai_recommendations')
      .where({ id: recommendationId })
      .forUpdate()
      .first();
    
    if (rec.status !== 'PENDING') {
      throw new Error('Recommendation already processed');
    }
    
    // 2) 추천 상태 갱신
    await trx('ai_recommendations').where({ id: recommendationId }).update({
      status: action,
      reviewed_by: actorId,
      reviewed_at: new Date(),
      review_note: reason || null
    });
    
    // 3) 감사 기록 (append-only)
    await trx('approval_history').insert({
      recommendation_id: recommendationId,
      action,
      original_content: rec.recommendation_json,    // 당시 시점 스냅샷
      modified_content: modifiedContent || null,
      reason: reason || null,
      actor_id: actorId
    });
    
    return { ok: true };
  });
}
```

### 4.3 감사 추적 뷰어 컴포넌트 (`AuditTrailViewer`)
```typescript
export interface AuditTrailViewerProps {
  recommendationId: number;
}

// 표시 정보:
// - 추천 생성 시각, 입력 데이터 요약, AI 응답 원본
// - 검토자, 결정 시각, 액션 종류, 사유, 수정 내용
// - 시간순 타임라인 형태
```

### 4.4 감사 조회 API 엔드포인트 (공통)
| 엔드포인트 | 권한 | 설명 |
|-----------|------|------|
| `GET /api/audit/recommendations/:id` | HR Admin | 단일 추천의 전체 이력 |
| `GET /api/audit/actors/:userId` | HR Admin | 특정 담당자의 결정 이력 |
| `GET /api/audit/export?from=&to=&module=` | HR Admin | CSV 내보내기 (감사 대응) |

### 4.5 RLS (Row Level Security) 정책 예시
```sql
-- approval_history 는 INSERT 만 허용, UPDATE/DELETE 금지
ALTER TABLE approval_history ENABLE ROW LEVEL SECURITY;

CREATE POLICY appr_hist_insert_only ON approval_history
  FOR INSERT TO app_role
  WITH CHECK (true);

CREATE POLICY appr_hist_select_authorized ON approval_history
  FOR SELECT TO app_role
  USING (
    -- HR Admin 은 전체 조회, HR Manager 는 본인 관련만
    current_setting('app.user_role') = 'HR_ADMIN'
    OR actor_id = current_setting('app.user_id')::bigint
  );

-- UPDATE/DELETE 정책을 만들지 않음 → 자동으로 차단됨
```

### 4.6 감사 추적 무결성 검증 (주기적 점검)
- 매일 자정 배치: `ai_recommendations.status != 'PENDING'` 인데 `approval_history` 가 없는 행 탐지 → 알림
- 매주 점검: `approval_history.original_content` 가 `ai_recommendations.recommendation_json` 과 불일치 시 알림

---

## 5. 컴포넌트 사용 가이드 요약

| 컴포넌트 | 패키지 위치 | 사용 모듈 |
|---------|-------------|-----------|
| `ApprovalCard` | `packages/ui-common/src/ApprovalCard` | 4개 모듈 모두 |
| `ConfidenceWidget` | `packages/ui-common/src/ConfidenceWidget` | ApprovalCard 내부 + 목록 뷰 |
| `NotificationBell` | `packages/ui-common/src/NotificationBell` | 글로벌 헤더 |
| `AuditTrailViewer` | `packages/ui-common/src/AuditTrailViewer` | 상세 페이지 + 관리자 페이지 |
| `notify()` (서버) | `packages/notification-service` | 4개 모듈 서비스 |
| `recordApproval()` (서버) | `packages/audit-logger` | 4개 모듈 서비스 |
| `callClaude()` (서버) | `packages/claude-client` | 4개 모듈 서비스 |

모든 모듈 개발자는 새 컴포넌트·헬퍼를 만들기 전에 위 공통 컴포넌트를 먼저 검토하고, 필요한 경우 공통 컴포넌트에 prop을 추가하는 방향으로 협업한다.
