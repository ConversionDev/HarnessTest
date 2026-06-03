# contracts/ — 공유 데이터 계약 (SSOT)

6명이 병렬로 작업할 때 **경계면이 깨지지 않도록** 입출력 스키마를 못 박는 폴더다.
(작업순서.md Phase 0.1 — "여기만 잡으면 통합 지옥의 80%가 예방된다")

## 계약 4종

| 스키마 | 의미 | 원본(Pydantic) |
|--------|------|----------------|
| `persona.schema.json` | 시뮬레이션 입력 페르소나 | `backend/app/schemas/persona.py` |
| `ad.schema.json` | 광고 분석 결과 (반응 엔진 입력) | `backend/app/schemas/ad.py` |
| `reaction.schema.json` | 페르소나 1명의 단일 반응 | `backend/app/schemas/reaction.py` |
| `result.schema.json` | 집계/예측 결과 (지표 + 신뢰구간) | `backend/app/schemas/result.py` |

`*.example.json` 은 각 계약의 예시 1건(사람이 읽는 용도, export 시 자동 검증).
`fixtures/` 는 bake-off·프론트가 공유하는 공통 입력 셋(별도 README 참조).

## SSOT 체인 — Pydantic 원본, 나머지는 전부 생성물

```
backend/app/schemas/*.py            ← 원본 SSOT (여기만 손으로 고친다)
   │  uv run python backend/scripts/export_contracts.py
   ▼
contracts/*.schema.json             ← 생성물 (+ 예시·픽스처 계약 검증)
   │  pnpm gen:types
   ▼
frontend/app/lib/contracts/*.d.ts   ← 생성물 (프론트 타입, 드리프트 0)
```

- `*.schema.json`, `*.d.ts` 를 손으로 고치지 말 것. **Pydantic 모델을 고치고 재생성**한다.
- export 스크립트는 `*.example.json` 과 `fixtures/*` 를 모델로 **검증**한다(계약 drift 차단).

## 변경 규칙 🔴

- 계약(스키마) 변경 = **PR 전원 리뷰 필수.** 한 명이 임의로 필드를 바꾸면 다른 도메인이 전부 깨진다.
- bake-off 참가안은 전부 이 계약의 `reaction.schema.json` 모양으로 출력해야 한다(채점 G1).
