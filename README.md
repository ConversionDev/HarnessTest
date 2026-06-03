# Click Me — AI 광고 시뮬레이터

AI 페르소나 집단에게 광고를 **집행 전에** 노출해 CTR/CVR/ROAS/VTR을 예측하는 시뮬레이터. (6인 팀)
> 가치: ① 방향성 검증(A/B 우열) · ② 문제 조기 발견 · ③ 데이터 기반 의사결정.

📌 **이 문서가 전체 구조의 단일 가이드입니다.** 결정 근거 = [docs/adr/](docs/adr/) · 현재 진행 = [docs/planning/작업현황.md](docs/planning/작업현황.md)

---

## 🚀 빠른 시작
```powershell
copy .env.example .env                              # 루트 단일 .env (Python만 읽음)
uv sync                                             # Python 3.12 + 의존성
docker compose -f infra/docker-compose.yml up -d   # (선택) 공유 Postgres
# 터미널 2개
cd backend; uv run python main.py                  # api  → http://localhost:8000/docs
cd frontend; pnpm dev                              # web  → http://localhost:3000
```

---

## 🏛️ 전체 구조 — 스키마 격리형 모듈러 모노리스

완전한 MSA는 6인 주니어에게 과합니다(분산 트랜잭션·네트워크·배포 복잡도). 대신 **물리 서버는 단일화(Python 1, Java 1)하되, 모듈과 DB 스키마는 철저히 분리**합니다. → MSA의 *도메인 소유권·보안 격리*는 얻고, 인프라 비용은 모노리스 수준.

![시스템 아키텍처](docs/diagrams/architecture.svg)

```
                     [ web · Next.js ]                  ← 클라이언트
                            │  (rewrites = 라우팅)
        ┌───────────────────┴───────────────────┐
        ▼ /api/auth/*                            ▼ /api/*  (+JWT)
   [ auth · Java/Spring ] ⏳P2            [ api · Python/FastAPI ]  ← 현재 가동
        │ (auth 스키마)                          │ (app 스키마)
        └───────────────┬───────────────────────┘
                        ▼
        [ PostgreSQL · 단일 ]  schema 격리: auth / app  + 서비스별 최소권한 계정
        ⏳P2: infra/gateway(nginx) = 스타 hub로 라우팅 통합
```

### 폴더 → 역할 지도
| 폴더 | 역할 | 설명 |
|------|------|------|
| `frontend/` | **web** | Next.js, 클라 라우팅(rewrites) |
| `backend/app/api/` | **HUB** | 얇은 HTTP 라우터 |
| `backend/app/orchestration/` | **ORCHESTRATOR** | 제어 흐름(루프·팬아웃·비용게이트) |
| `backend/app/domains/` | **SPOKES** | 도메인 에이전트(하네스 스킬과 1:1) |
| `backend/app/core/` | **KERNEL** | agent·registry·llm·cost·structured |
| `backend/app/schemas/` ↔ `contracts/` | **CONTRACT** | Pydantic 원본 → JSON/TS 생성(SSOT) |
| `backend/app/db/` | **PERSISTENCE** | app 스키마(ORM·Alembic) |
| `auth/` ⏳P2 | **auth** | Java/Spring Security, auth 스키마 |
| `infra/` | 인프라 | docker-compose · db/init.sql · (⏳gateway) |
| `docs/` · `.claude/` | 문서 · 하네스 | ADR·기획 · 개발 에이전트/스킬 |

---

## 🐍 AI·비즈니스 레이어 (Python) — 경량 헥사고날
외부 도구(OpenAI/Claude/DB) 변화가 **AI 코어 로직에 닿지 않도록** 포트·어댑터를 *느슨하게* 적용.
- **코어(`domains/`):** LLM 프롬프트 흐름·페르소나 규칙·반응 평가 등 순수 로직.
- **어댑터(`core/`):** 인바운드=FastAPI(`api/`), 아웃바운드=SQLAlchemy 저장소·OpenAI/Anthropic 호출(`core/llm`,`core/cost`,`core/structured`).
- **효과:** VLM을 OpenAI→자체 호스팅으로 바꿔도 코어는 그대로, **어댑터만 교체**. (풀 헥사고날 프레임워크는 ❌ 과설계 — 어댑터+계약 수준만)

---

## 🤖 에이전트 워크플로우 — 오케스트레이터 패턴
에이전트끼리 무분별하게 부르는 Choreography ❌ → **중앙 오케스트레이터가 흐름 통제**.
- `orchestration/`이 전체 State를 쥐고 **페르소나 빌더 → VLM 분석 → 반응 평가 → 집계** 순서로 할당·취합.
- 구현: Phase 0/1 **plain async**, 복잡도 오르면 **LangGraph**로 승격(강제 X).
- **에이전트 간 의존성 제거:** 스포크는 서로 모르고, **`contracts` 입출력 규격**만 맞추면 됨 → 주니어 병렬 충돌 0.

### 에이전트 추가 = 항상 4스텝
1. `contracts/<x>.schema.json` 계약 정의
2. `domains/<x>/`에서 `core.agent.Agent` 구현
3. `core.registry` 등록 → orchestration이 조립(타 코드 무수정)
4. `.claude/skills/<x>` (하네스도 동일 이름)

---

## 📝 데이터 조회·로그 — 경량 CQRS
무거운 시뮬 연산 중에도 사용자가 진행 상황을 매끄럽게 보도록 **명령(Command)과 조회(Query)를 가볍게 분리**.
- **Command:** 시뮬 상태·결과 → `app_schema.simulation_results`(+ 오케스트레이터 State).
- **Query/이벤트:** 각 단계 통과 시 `app_schema.agent_logs`에 **Append-Only** 로그 → 프론트는 이 테이블만 가볍게 읽어 타임라인.
- **실시간 전달:** **SSE(`/api/stream`)**. (풀 CQRS 장치=커맨드버스·읽기모델 분리는 ❌ 과설계)

---

## 🔄 전체 서비스 로직 (런타임 데이터 흐름)
```
❶ 로그인:  [web] → [auth(Java)] → auth_schema 검증 → JWT 발급 → [web]
❷ 시뮬:    [web] (광고+JWT) → [api(FastAPI)] JWT 서명만 검증(무상태, Java DB 조회X) → user_id
                → [orchestration] State 생성
                   ├ VLM 분석 노드      → agent_logs append
                   ├ 페르소나 빌더 노드  → agent_logs append
                   └ 반응 평가 노드      → agent_logs append → simulation_results
                → [web 로그 탭] agent_logs 폴링/SSE 로 "분석 중…" 타임라인
```
**원칙:** Java↔Python은 물리 결합 0 — **오직 JWT 토큰 규격(`contracts/token.schema.json` ⏳P2)** 으로 느슨하게 소통.

---

## 🗄️ 데이터 계층
- **단일 PostgreSQL**, 스키마 격리: `app`(Python/**Alembic**) · `auth`(Java/`infra/db/init.sql`, **Flyway 미사용** — 작고 안정적) · **서비스별 최소권한 계정**.
- 안전성: Python 실수/Alembic autogenerate가 `auth` 스키마를 **물리·권한적으로 못 건드림**.
- 캐시(Redis)·스토리지(R2)는 후순위(P3/P4).

---

## 🧭 단계별 도입 (이때 이 스택만)
| Phase | 추가 |
|-------|------|
| 0 (지금~1주) | contracts+fixtures+Ollama → **bake-off** Gate. orchestration=plain async |
| 1 | Postgres+Alembic+CRUD, reaction→result 집계, SSE, Next 대시보드 |
| 2 | **auth(Java)**+JWT 계약, app 스키마 이행, content②·campaign③, 채팅 UI |
| 3 | grounding(Criteo·소액)+Redis 캐시 |
| 4+ | VLM, R2, Playwright, pgvector · **5:** campaign-exec(Java) 예산 가드레일 |

---

## 📚 더 깊이
- 결정: [ADR-0001 스택](docs/adr/0001-기술스택-데이터-인프라.md) · [ADR-0002 polyglot·역할·인증](docs/adr/0002-polyglot-역할레이어-인증-로깅.md)
- 기획: [작업순서](docs/planning/광고시뮬레이터_작업순서.md) · [bake-off 채점표](docs/planning/시뮬레이터_bakeoff_채점표.md) · [작업현황](docs/planning/작업현황.md)
- 모듈 사용법: [backend](backend/README.md) · [contracts](contracts/README.md) · [infra](infra/README.md)
