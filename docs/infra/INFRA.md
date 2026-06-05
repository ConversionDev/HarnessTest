# Click Me — 인프라 요약 (멘토링용 1-pager)

> 목적: **“지금(P0/1)에 왜 이 정도 인프라인지”**와 **“어떻게 단계적으로 확장할지(P1~P3)”**를 한 장에서 설명한다.  
> 근거 문서: `docs/adr/0001-기술스택-데이터-인프라.md`, `docs/adr/0002-polyglot-역할레이어-인증-로깅.md`, `infra/README.md`, 루트 `README.md`

---

## 1) 현재 원칙 (왜 이렇게 구성했나)

- **인프라는 “지루하게”**: 관리형·무료티어·표준·가역적(잘못 골라도 교체 가능) 우선.
- **핵심 리스크는 인프라가 아니라 시뮬레이션 품질(가상 ≠ 현실)** → P0/1은 **contracts + bake-off + 안정성**이 1순위.
- 6인 병렬 개발에서 가장 큰 비용은 “통합 지옥” → **계약(SSOT) + CI 드리프트 게이트**로 예방.

---

## 2) 현재(P0/1) 토폴로지 — “Postgres만 띄우는 게 맞다”

### 런타임(개발 시)

```
web (Next.js)  ──(rewrites)──►  api (FastAPI, Python 3.12, uv)
                                     │
                                     ▼
                                postgres (Docker)
```

- **gateway(nginx/traefik) 미도입**: 멀티 서비스(P2) 전에는 과설계. 지금은 Next.js rewrites가 라우팅을 대신.
- **redis 미도입**: 캐시·rate-limit이 아플 때(P3)에만 추가.
- **auth(Java) 미도입**: Phase 2에서만 도입(인증은 경계·보안 critical).

---

## 3) 폴더별 “인프라 관련” 맵

| 경로 | 역할 |
|------|------|
| `infra/docker-compose.yml` | 로컬 dev 인프라(지금은 postgres만). P1~P3 목표 토폴로지를 **주석으로 명시** |
| `infra/db/init.sql` | DB 부트스트랩: `app`/`auth` 스키마 + 최소권한 계정 + auth 테이블(1회 생성) |
| `.env.example` | 루트 단일 환경 변수 템플릿(SSOT). **Python만 로드** |
| `pyproject.toml`, `uv.lock`, `.python-version` | Python 3.12 + 의존성 고정(uv) |
| `pnpm-workspace.yaml`, `pnpm-lock.yaml` | Node/Next 의존성 고정(pnpm) |
| `.github/workflows/ci.yml` | 계약 드리프트·lint·build·smoke 게이트 |

---

## 4) 로컬 실행(CLI 기준) — 팀원 온보딩 최소 명령

저장소 루트에서:

```powershell
copy .env.example .env
uv sync
pnpm install

# (선택) DB
docker compose -f infra/docker-compose.yml up -d

# 터미널 2개
cd backend;  uv run python main.py     # http://localhost:8000/docs
cd frontend; pnpm dev                 # http://localhost:3000
```

---

## 5) 환경 변수(.env) 정책

- `.env`는 **루트 1개(SSOT)**.
- **Python 백엔드만 읽는다**(Next.js는 루트 `.env`를 읽지 않도록 설계 → LLM 키 노출 방지).
- 로컬 개발에서 비용 0을 위해 `LLM_BASE_URL`을 Ollama로 바꿀 수 있다.

---

## 6) DB 인프라 설계: 단일 Postgres + 스키마 격리

### 왜 “단일 Postgres”인가?

- 6인 주니어 + MVP 단계에서 MSA DB 분리는 운영 비용이 급증.
- 대신 **스키마 격리 + 최소권한 계정**으로 “안전”과 “소유권”을 확보.

### init.sql 핵심

- 스키마: `app`(Python/Alembic), `auth`(Java)
- 계정: `app_user`는 `app`만, `auth_user`는 `auth`만 (교차 접근 기본 거부)
- auth 테이블은 작고 안정적이라 **Flyway 없이 1회 생성**(진화하면 재검토)

---

## 7) CI/품질 게이트 (인프라 관점에서 중요한 이유)

CI는 단순 빌드가 아니라 **“계약 붕괴를 막는 인프라”**다.

- **contracts drift check**:
  - `uv run python backend/scripts/export_contracts.py`
  - `pnpm gen:types`
  - 생성 후 `git diff --exit-code`로 drift를 차단
- 백엔드: ruff
- 프론트: eslint + Next build
- bake-off scorer smoke: `score_bakeoff.py --smoke ...`

---

## 8) Phase별 확장 계획(인프라만)

| Phase | 추가되는 infra | 이유 |
|------|-----------------|------|
| P0/1 (지금) | `postgres`만 | 핵심은 bake-off/계약/스텁 E2E |
| P1 | `api` 컨테이너(선택) | 개발 환경 재현성/배포 실험 |
| P2 | `auth(Java)` + `web` + `gateway(nginx)` | 멀티 서비스 라우팅 통합, auth 분리 |
| P3 | `redis` | 캐시·rate-limit·큐가 “아플 때만” |

---

## 9) 멘토링 때 물어볼 질문(추천)

- **P0/1에서 postgres만 두는 게 적절한가?** (지금 단계에서 과/부족 인프라)
- **단일 Postgres + 스키마 격리**가 팀 규모/일정에 맞는가? (대안: Neon branch, Supabase 등)
- **gateway 도입 시점(P2)**이 맞는가? (Next rewrites로 언제까지 버틸지)
- **auth(Java) 도입의 타이밍/범위**가 적절한가? (관리형 auth 대안 포함)
- **CI 게이트(contracts drift)** 수준이 적절한가? (너무 빡빡/느슨한지)
- “0원” 로컬 전략(Ollama)과 실제 데모/발표 전략(유료 LLM 2티어)의 균형은?

---

## 10) 한 줄 요약

> 지금은 **contracts(SSOT) + bake-off + 최소 인프라(postgres)**로 “핵심 리스크”에 집중하고,  
> 멀티 서비스가 실제로 생기는 순간(P2)에만 **gateway/auth/redis**를 붙이는 **phase-gating** 전략이다.

