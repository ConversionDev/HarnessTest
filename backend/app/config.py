"""애플리케이션 설정. 환경 변수(backend/.env)에서 로드한다."""
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

# 실행 위치(cwd)와 무관하게 backend/.env 를 찾도록 절대 경로로 고정.
_ENV_FILE = Path(__file__).resolve().parent.parent / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=str(_ENV_FILE), extra="ignore")

    # LLM (OpenAI SDK 호환)
    llm_base_url: str = "https://api.openai.com/v1"
    llm_api_key: str = ""
    llm_model_name: str = "gpt-4o-mini"

    # 데이터 레이어 (Phase 1 이후)
    database_url: str = "postgresql://postgres:postgres@localhost:5432/adsim"
    redis_url: str = "redis://localhost:6379/0"

    # CORS
    frontend_origin: str = "http://localhost:3000"


settings = Settings()
