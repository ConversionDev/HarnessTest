# ADR-0002 — Polyglot 경계 · 역할 레이어 · 인증 · 로깅

| 항목 | 내용 |
|------|------|
| 상태 | Accepted (리드 승인) |
| 날짜 | 2026-06-03 |
| 관계 | ADR-0001의 "no Java/모노리스"를 **부분 갱신**(Java를 2개 영역에 한정 도입) |
| 관련 | [루트 README](../../README.md) · `contracts/` |

## 맥락
전체 구조를 확실히 고정한다. 목표는 **복잡도 ↓ + 파트별 경계 명확(6인 병렬) + 에이전트 확장성 ↑**.
원칙: AI/데이터 코어는 Python, *결정론·안전critical* 영역만 Java, 데이터는 격리, 인터페이스는 contracts.

## 결정

### 1. 서비스(배포 단위)
- `web`(Next.js) · `api`(Python/FastAPI) — 지금.
- `auth`(Java/Spring) — **Phase 2**. `campaign-exec`(Java, 예산 집행 가드레일) — **Phase 5(선택)**.

### 2. 역할 레이어 (api 모노리스 내부 — 서비스 아님)
`HUB(api/)` → `ORCHESTRATOR(orchestration/)` → `SPOKE(domains/*)`, 공용 `KERNEL(core/)`, `CONTRACT(schemas↔contracts/)`, `PERSISTENCE(db/)`. 스포크끼리 직접 호출 금지 — orchestrator가 contracts로 조립.

### 3. Java의 정당 영역은 2곳뿐
- **인증**(Spring Security) — 성숙한 auth 프레임워크.
- **Phase 5 예산 집행 가드레일**(FR-8, 결정론·멱등성·트랜잭션) — 실제 돈. *advisory(Python) ↔ action(Java)* 분리.
- 그 외(에이전트·시뮬·analytics·grounding·VLM)는 **Python 고정**(생태계·집중).

### 4. 데이터 — 단일 Postgres, 스키마 격리
- `app` 스키마(Python/**Alembic**) + `auth` 스키마(Java) + **서비스별 최소권한 계정**.
- 🟢 **Flyway 미사용.** auth 스키마는 작고 안정적(users·credentials·user_roles) → **`infra/db/init.sql`** 으로 1회 생성(또는 Spring `ddl-auto` dev). auth가 실제로 진화하면 그때 마이그레이션 도구 재검토.
- app 스키마는 자주 바뀌므로 Alembic 유지 — *비대칭이 정상*.

### 5. 인증 토큰 (JWT)
- Java가 **발급**, FastAPI는 **서명만 검증**(내부 시크릿/JWKS, **Java DB 조회 X** = 무상태).
- 토큰 클레임(`sub`,`roles`,`exp`…)은 `contracts/token.schema.json`(Phase 2)로 고정.

### 6. 로깅·실시간 — CQRS 풀장치 ❌, "로그 + SSE"
- `app_schema.agent_logs` **append-only**(감사/이력) + 진행률은 **SSE(`/api/stream`)** push.
- 형식적 CQRS(커맨드 버스·읽기모델 분리·프로젝션)는 **과설계** → 도입 안 함. "append 로그 + SSE"로 동일 UX 달성.

### 7. 헥사고날 — *경량 원칙만*
- `core/`의 어댑터(llm/db/external) + contracts 경계 수준으로 적용. 모듈마다 ports/adapters 풀-프레임워크는 ❌(주니어 ceremony).

### 8. 오케스트레이터 — LangGraph는 *선택*
- Phase 0/1은 **plain async**. 그래프 복잡도(조건분기·재시도·상태)가 오르면 LangGraph 채택. **bake-off를 막지 않음**(엔진 내부 자유 원칙).

## 영향
- Python 실수/Alembic autogenerate가 `auth` 스키마를 **물리·권한적으로 못 건드림**(안전성).
- Java↔Python이 분리돼 한쪽 장애가 다른 쪽을 즉시 죽이지 않음(단, auth 다운 시 *신규* 토큰 발급 불가 — 기존 토큰은 동작).
- 에이전트 추가 = `domains/<x>/` + `core.agent` 구현 + registry 등록 + contract — **레고 결합**.

## 미결
- 인증 제공자 세부(Spring Security 자체 vs 관리형 보조) — Phase 2 전.
- Python을 `public` → `app` 스키마로 이행하는 시점 — auth 통합 착수 시(현재는 public, 동작 중).
