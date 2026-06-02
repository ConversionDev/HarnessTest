---
name: ad-sim-orchestrator
description: 광고 시뮬레이터 전체 개발 파이프라인을 조율하는 오케스트레이터. 6개 도메인(페르소나·시뮬레이션·비용최적화·분석·매체자동화·콘텐츠생성) 에이전트를 병렬 팬아웃으로 실행하고 통합·QA를 수행한다. "광고 시뮬레이터 만들어줘", "시뮬레이터 구축 시작", "전체 파이프라인 실행", "시스템 개발 시작", "다시 실행", "재실행", "특정 도메인만 수정", "이전 결과 기반 개선", "시뮬레이터 업데이트" 요청 시 반드시 이 스킬을 사용할 것.
---

## 실행 모드
하이브리드: Phase 2(도메인 개발) → 서브 에이전트 병렬 팬아웃 | Phase 4(QA) → 단일 QA 에이전트

## Phase 0: 컨텍스트 확인

`_workspace/` 디렉토리 존재 여부로 실행 모드 결정:

| 상황 | 조치 |
|------|------|
| `_workspace/` 없음 | 초기 실행 — Phase 1부터 전체 실행 |
| `_workspace/` 있음 + 부분 수정 요청 | 해당 도메인 에이전트만 재호출 |
| `_workspace/` 있음 + 새 광고 입력 | `_workspace/`를 `_workspace_prev/`로 이동 후 새 실행 |

## Phase 1: 공통 계약 수립

모든 에이전트가 사용할 공유 스키마를 먼저 확정하고 `_workspace/00_shared_contracts.md`에 저장한다.

```markdown
# 공통 데이터 계약 v{version}

## 페르소나 스키마
[persona-builder-dev와 합의된 Pydantic 모델 필드 목록]

## 시뮬레이션 결과 스키마
[simulation-engine-dev와 합의된 결과 JSON 구조]

## API 엔드포인트 계약
- POST /personas → persona-builder (FastAPI)
- GET  /personas/representative → persona-builder
- POST /simulate → simulation-engine
- GET  /results/{simulation_run_id} → analytics
- POST /copy/generate → content-generator
- POST /automate/campaign → platform-automation
```

## Phase 2: 병렬 도메인 개발 (서브 에이전트 팬아웃)

6개 에이전트를 동시 호출한다. 각 에이전트는 `_workspace/00_shared_contracts.md`를 기반으로 독립 개발한다.

```
Agent(persona-builder-dev,      model="opus", run_in_background=True)
Agent(simulation-engine-dev,    model="opus", run_in_background=True)
Agent(cost-optimizer-dev,       model="opus", run_in_background=True)
Agent(analytics-dev,            model="opus", run_in_background=True)
Agent(platform-automation-dev,  model="opus", run_in_background=True)
Agent(content-generator-dev,    model="opus", run_in_background=True)
```

각 에이전트 프롬프트에 포함할 내용:
- `_workspace/00_shared_contracts.md` 경로 (반드시 읽을 것)
- 담당 도메인 범위
- 산출물 저장 경로: `_workspace/02_{domain}/`
- 참조할 스킬: 각 도메인 전용 스킬명

## Phase 3: 통합 레이어

Next.js(프론트) ↔ FastAPI(백엔드) 연동을 구현한다. 모든 백엔드 도메인은 단일 FastAPI 앱(`backend/app`)의 라우터로 통합되고, 프론트는 API 클라이언트로 호출한다.

```typescript
// frontend/lib/api.ts — Next.js → FastAPI 호출
const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "http://localhost:8000";

export async function runSimulation(adId: string, personaIds: string[]) {
  const res = await fetch(`${API_BASE}/api/simulations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ad_id: adId, persona_ids: personaIds }),
  });
  if (!res.ok) throw new Error(`simulation failed: ${res.status}`);
  return res.json();
}
```

통합 산출물: `_workspace/03_integration/`
- FastAPI 도메인 라우터 통합 (`backend/app/main.py`에 등록)
- Next.js API 클라이언트 + 공통 TypeScript 타입
- SSE 진행률 구독 (`GET /api/stream/{simulation_id}`)

## Phase 4: QA

```
Agent(ad-sim-qa, model="opus")
프롬프트: "경계면 1(persona↔simulation), 2(simulation↔analytics), 
           페르소나 오염 테스트, Max Turns 검증을 모두 수행하고
           _workspace/04_qa_report.md에 저장하라"
```

QA 실패 시: 해당 도메인 에이전트만 재호출하여 수정 → QA 재실행

## Phase 5: 엔드-투-엔드 데모

시나리오:
1. 페르소나 5명 생성 (대표 3명 포함)
2. 테스트 광고 소재 입력
3. Cascade 파이프라인 실행 (스크리닝 → 전체)
4. 결과 리포트 출력 (CTR/VTR/ROAS + 업계 평균 비교)
5. 카피 변형 3개 생성

## 에러 핸들링

| 에러 유형 | 처리 방식 |
|----------|----------|
| 에이전트 실패 | 해당 산출물 없이 진행, 리포트에 누락 명시 |
| 스키마 불일치 | QA 에이전트 즉시 재호출 |
| 비용 초과 | 시뮬레이션 중단, 부분 결과 반환 |
| Cascade 실패 | 반려 이유 반환, 카피 재생성 제안 |

## 테스트 시나리오

**정상 흐름:**
"20대 여성 대상 패션 쇼핑몰 인스타그램 광고를 시뮬레이션해줘"
→ 페르소나 생성 → Cascade 스크리닝 통과 → 전체 시뮬레이션 → CTR/VTR 리포트 + 카피 3개

**에러 흐름 (스크리닝 실패):**
CTR < 1% → "광고 반려: 대표 페르소나 3명 모두 클릭 의향 없음. failed_reasons: [가격 미표시, 혜택 불명확]. 카피 수정 후 재시뮬레이션 권고"
