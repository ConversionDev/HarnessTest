"""애플리케이션 설정. 환경 변수(저장소 루트 .env)에서 로드한다."""

from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# 실행 위치(cwd)와 무관하게 "저장소 루트" .env 를 찾도록 절대 경로로 고정.
_ENV_FILE = Path(__file__).resolve().parent.parent.parent / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=str(_ENV_FILE), extra="ignore")

    # API 서버 (backend/main.py 러너)
    api_host: str = "127.0.0.1"
    api_port: int = 8000
    api_reload: bool = True

    # LLM (OpenAI SDK 호환) — FR-7.4 2티어
    llm_base_url: str = "https://api.openai.com/v1"
    llm_api_key: str = ""
    llm_model_generation: str = Field(
        default="gpt-4o-mini",
        description="페르소나 반응 생성(싼 모델)",
    )
    llm_model_analysis: str = Field(
        default="gpt-4o",
        description="집계·인사이트·검증 리포트(비싼 모델)",
    )

    # 비용·안정 (FR-7.1~7.2, bake-off G3)
    max_turns: int = Field(default=5, ge=1, le=50, description="에이전트 1회 시뮬 최대 턴")
    daily_token_limit: int = Field(
        default=500_000,
        ge=1,
        description="일일 토큰 상한(팀 공용 dev 기준, 초과 시 차단)",
    )
    bakeoff_cost_cap_usd: float = Field(
        default=0.20,
        ge=0.0,
        description="bake-off 1회 풀런 비용 상한(채점표 G3)",
    )

    # 데이터 레이어 — docs/adr/0001 (phase-gating)
    database_url: str = "postgresql+psycopg://postgres:postgres@localhost:5432/adsim"
    redis_url: str = "redis://localhost:6379/0"

    # 객체 스토리지 (R2) — Phase 4
    r2_endpoint: str = ""
    r2_access_key_id: str = ""
    r2_secret_access_key: str = ""
    r2_bucket: str = ""

    # 인증 — Phase 2+
    auth_secret_key: str = ""

    # CORS
    frontend_origin: str = "http://localhost:3000"

    @property
    def llm_model_name(self) -> str:
        """하위 호환: generation 모델과 동일."""
        return self.llm_model_generation


settings = Settings()
