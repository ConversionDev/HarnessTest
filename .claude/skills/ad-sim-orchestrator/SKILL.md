---
name: ad-sim-orchestrator
description: 광고 시뮬레이터 전체 개발 파이프라인을 조율하는 오케스트레이터. 6개 도메인(페르소나·시뮬레이션·비용최적화·분석·매체자동화·콘텐츠생성) 에이전트를 병렬 팬아웃으로 실행하고 통합·QA를 수행한다. "광고 시뮬레이터 만들어줘", "시뮬레이터 구축 시작", "전체 파이프라인 실행", "시스템 개발 시작", "다시 실행", "재실행", "특정 도메인만 수정", "이전 결과 기반 개선", "시뮬레이터 업데이트" 요청 시 반드시 이 스킬을 사용할 것.
---

## SSOT (반드시 먼저 읽을 것)

| 항목 | 경로 |
|------|------|
| 데이터 계약 | `contracts/*.schema.json` · `contracts/README.md` |
| Pydantic 원본 | `backend/app/schemas/*.py` |
| bake-off 픽스처 | `contracts/fixtures/personas.json` · `ads.json` |
| API 라우터 | `backend/app/main.py` (`/api/ads`, `/personas`, `/simulations`, `/reports`, `/stream`) |
| 프론트 API | `frontend/app/lib/api.ts` (Next rewrite → FastAPI) |
| 설정 | 루트 `.env` · `backend/app/config.py` |
| ADR | `docs/adr/0001-기술스택-데이터-인프라.md` |

계약 변경 시: Pydantic 수정 → `uv run python backend/scripts/export_contracts.py` → `pnpm gen:types`

## 에이전트 실행 로그 (선택)

Claude Code 세션 산출물만 `.agent-runs/`에 둔다 (gitignore 대상). **코드·계약 SSOT는 repo 본문**에 반영한다.

| 상황 | 조치 |
|------|------|
| `.agent-runs/` 없음 | 전체 파이프라인 또는 요청 범위만 실행 |
| 부분 수정 요청 | 해당 도메인 에이전트만 재호출 |
| 새 bake-off 라운드 | `.agent-runs/`를 `.agent-runs_prev/`로 이동 후 새 실행 |

## Phase 0: bake-off (전원 ①, 1~2주)

1. `docs/planning/시뮬레이터_bakeoff_채점표.md` 임계값 합의
2. 참가자는 `contracts/fixtures/` 동일 입력으로 `reaction.schema.json` 형태 출력
3. 제출: `results_{이름}.jsonl` (10페르소나 × 2광고 × N반복)
4. 채점: `uv run python backend/scripts/score_bakeoff.py results_{이름}.jsonl`
5. Gate G1~G3 통과 + Q 최고점 → `backend/app/simulation/`에 merge

## Phase 1: 병렬 도메인 개발 (서브 에이전트 팬아웃)

bake-off **계약 freeze 이후** 2-2-2 전환. 6개 에이전트 동시 호출:

```
Agent(persona-builder-dev,      run_in_background=True)
Agent(simulation-engine-dev,    run_in_background=True)
Agent(cost-optimizer-dev,       run_in_background=True)
Agent(analytics-dev,            run_in_background=True)
Agent(platform-automation-dev,  run_in_background=True)
Agent(content-generator-dev,    run_in_background=True)
```

각 프롬프트에 포함:
- 위 SSOT 표의 경로
- 담당 도메인 (`backend/app/{personas,simulation,content,campaign,...}/`)
- 해당 `.claude/skills/{domain}/SKILL.md`
- 산출물은 **실제 코드·테스트**로 repo에 PR (`.agent-runs/`는 메모용만)

## Phase 2: 통합 레이어

- FastAPI 라우터는 `backend/app/api/`에 유지·확장
- 프론트는 `frontend/app/lib/api.ts` + `/api/*` rewrite
- SSE: `GET /api/stream/{simulation_id}`

## Phase 3: QA

```
Agent(ad-sim-qa)
프롬프트: ad-sim-qa 스킬대로 스키마·페르소나 오염·Max Turns·경계면 검증.
리포트는 .agent-runs/qa_report.md (또는 PR 코멘트)에 저장.
```

## Phase 4: E2E 데모 (Walking Skeleton 이후)

1. fixtures 10명 + 광고 A/B
2. Cascade(대표 3명) → 전체 반응
3. result 집계 + 리포트
4. (Phase 2+) 카피 변형

## 에러 핸들링

| 에러 | 처리 |
|------|------|
| 스키마 불일치 | export_contracts + QA 재실행 |
| `settings.daily_token_limit` 초과 | 시뮬 중단, 부분 결과 |
| `settings.bakeoff_cost_cap_usd` 초과 (G3) | bake-off 탈락 |
| Cascade 실패 | 반려 사유 + 카피 재생성 제안 |

## 참고: 구 API·폴더 사용 금지

- `_workspace/` (삭제됨) — 사용하지 말 것
- `POST /simulate`, `GET /results/...` — `/api/simulations`, `/api/reports` 사용
- 인사시스템 모듈(RECRUITMENT 등) — 무관
