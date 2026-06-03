# infra/ — 인프라 (ADR-0002)

## 로컬 Postgres 띄우기
```powershell
docker compose -f infra/docker-compose.yml up -d
# 종료:  docker compose -f infra/docker-compose.yml down        (데이터 유지)
#        docker compose -f infra/docker-compose.yml down -v     (데이터 삭제)
```
- `db/init.sql` 이 최초 1회 실행 → `app`·`auth` 스키마 + 최소권한 계정(`app_user`/`auth_user`) + auth 테이블 생성.
- **Flyway 미사용**: auth 스키마는 작고 안정적이라 init.sql로 충분(ADR-0002).

## 스키마 소유권
| 스키마 | 소유 | 마이그레이션 |
|--------|------|-------------|
| `app`  | Python(FastAPI) | Alembic |
| `auth` | Java(Spring, P2) | init.sql (진화 시 재검토) |

> 현재 Python은 `public` 스키마에서 동작(Phase 1). `app` 스키마 이행은 auth 통합 착수(Phase 2) 시.

## 목표 토폴로지 (단계별로 채움 — "infra 미완"이 아니라 "단계 명시")
| 시점 | infra 구성 |
|------|-----------|
| **지금(P0/1, 단일 Python)** | `postgres` 만 — *지금은 이게 맞음*(단일 서비스에 gateway는 과설계) |
| **P1** | + `api`(backend Dockerfile) 서비스 |
| **P2(멀티 서비스)** | + `auth`(Java) + `web` + **`gateway/`(nginx) = ★스타 hub★** : `/api/auth/*`→auth · `/api/*`→api · `/`→web |
| **P3** | + `redis`(캐시·rate-limit) |

> 스타의 **중심(hub)** 은 코드가 아니라 **`infra/gateway/`(리버스 프록시)** 로 명시되며,
> *멀티 서비스가 실제로 생기는 P2* 에 추가한다. 그 전엔 프론트 rewrites가 라우팅을 대신.
> (서비스별 역할·전체 구조는 docker-compose.yml 주석 + [루트 README](../README.md))

## CI
계약 드리프트 게이트·lint·build는 `.github/workflows/ci.yml` 참조.
