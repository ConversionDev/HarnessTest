# 광고 시뮬레이터 — 백엔드 (FastAPI)

요구사항 문서 14절 아키텍처의 **API Gateway** 골격이다. (Phase 1: 라우터 스텁)

## 스택
- Python **3.12** (uv 관리, 루트 `.python-version`에 핀). 백엔드 + 추후 OASIS/CAMEL 공용 단일 환경.
- FastAPI + Uvicorn, Pydantic v2
- 의존성은 **루트 `pyproject.toml` + `uv.lock`** 으로 관리 (이 폴더에 별도 venv 없음)

## 실행 (저장소 루트에서)
```powershell
# 1) .env 준비 (최초 1회)
copy backend\.env.example backend\.env   # 값 채우기

# 2) 의존성 동기화 (최초/변경 시)
uv sync

# 3) 개발 서버
pnpm dev:api
#  = uv run uvicorn app.main:app --reload --port 8000 --app-dir backend
```
- API 문서: http://localhost:8000/docs
- 헬스체크: http://localhost:8000/health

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

> 현재 엔드포인트는 골격이다. 미구현은 `501`을 반환한다.
