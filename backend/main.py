r"""백엔드 실행 엔트리포인트 (러너).

습관 유지용 — `backend/` 폴더에서 아래처럼 실행한다:

    uv run python main.py          # uv 환경으로 바로 (권장: OS·머신 무관 동일)
    # 또는 루트 .venv 활성화 후
    #   Windows: ..\.venv\Scripts\Activate.ps1
    #   macOS/Linux: source ../.venv/bin/activate
    python main.py

- 앱 정의(FastAPI 객체)는 app/main.py 에 있고, 이 파일은 그걸 띄우는 러너다.
- host/port/reload 는 app/config.py(.env)에서 읽으므로 실행 설정이 한 곳에 모인다.
"""

from app.config import settings

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host=settings.api_host,
        port=settings.api_port,
        reload=settings.api_reload,
    )
