# 광고 시뮬레이터 — 백엔드 (FastAPI)

요구사항 문서 14절 아키텍처의 **API Gateway** 골격이다. (Phase 1: 라우터 스텁)

## 스택
- Python **3.12** (uv 관리, 루트 `.python-version`에 핀). 백엔드 + 추후 OASIS/CAMEL 공용 단일 환경.
- FastAPI + Uvicorn, Pydantic v2
- 의존성은 **루트 `pyproject.toml` + `uv.lock`** 으로 관리 (이 폴더에 별도 venv 없음)

## 공통 셋업 (팀원 전원, OS 무관 동일)
uv 기준으로 환경을 고정한다 — 누가 어느 머신에서 클론해도 같은 결과.
- Python 버전은 루트 `.python-version`(3.12)에 핀 → `uv` 가 자동으로 맞춘다.
- 의존성은 루트 `pyproject.toml` + `uv.lock` → `uv sync` 가 **정확히 동일한** 환경 재현.

```powershell
# 최초 1회 (저장소 루트에서)
copy .env.example .env                   # 루트 단일 .env — 값 채우기
uv sync                                  # 루트 .venv 생성 (Python 3.12 + 의존성)
```
> `.env` 는 **저장소 루트 1개**(SSOT)다. Python 백엔드만 읽으며, 프런트는 로드하지 않는다.

## PostgreSQL (Phase 1)

```powershell
# 저장소 루트 — Docker Desktop 실행 후
docker compose -f infra/docker-compose.yml up -d postgres

cd backend
uv run alembic upgrade head   # personas·ads 테이블 생성
uv run python main.py         # 기동 시 fixtures 비어 있으면 자동 시드
```

- `DATABASE_URL` — 루트 `.env` (기본: `postgresql://postgres:postgres@localhost:5432/adsim`)
- CRUD: `GET/POST /api/personas`, `GET /api/personas/representative`, `GET/POST /api/ads`
- `/health` 의 `database` 필드로 연결 확인

## 백엔드 실행 (`backend/` 폴더에서)

```powershell
cd backend
uv run python main.py        # uv 환경으로 바로 (권장: 활성화 불필요)
# 또는 .venv 활성화 후
#   ..\.venv\Scripts\Activate.ps1   (Windows) / source ../.venv/bin/activate (mac·linux)
#   python main.py
```
- host/port/reload 는 `app/config.py`(.env)에서 읽으므로 실행 설정이 한 곳에 모인다.
- API 문서: http://localhost:8000/docs
- 헬스체크: http://localhost:8000/health

> 구조: `app/main.py` = FastAPI 앱 정의, `main.py` = 그 앱을 띄우는 러너.

## 의존성 추가
```powershell
uv add <package>        # 런타임
uv add --dev <package>  # 개발용
```

## API 표면 (요구사항 14-1)
| 라우터 | 경로 | 도메인 |
|--------|------|--------|
| ads | `/api/ads` | 광고 업로드·분석 |
| personas | `/api/personas` | 페르소나 풀 |
| simulations | `/api/simulations` | 시뮬레이션 실행 |
| reports | `/api/reports` | 결과 리포트 |
| stream | `/api/stream` | SSE 진행률 |

> personas·ads 는 PostgreSQL CRUD. 시뮬·리포트·SSE·LLM 생성은 스텁/501.
