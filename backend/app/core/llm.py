"""LLM 라우터 — 2티어 모델 선택 (FR-7.4).

싼 모델 = 페르소나 반응 생성 / 비싼 모델 = 집계·인사이트·검증.
실제 OpenAI 호환 클라이언트 호출은 bake-off 단계에서 구현(LLM_BASE_URL).
모든 에이전트는 이 한 곳을 거쳐 모델을 고른다(교체·다양화가 한 곳에서).
"""

from __future__ import annotations

from typing import Literal

from app.config import settings

Task = Literal["generation", "analysis"]


def model_for(task: Task) -> str:
    return settings.llm_model_analysis if task == "analysis" else settings.llm_model_generation


def base_url() -> str:
    return settings.llm_base_url


# TODO(bake-off): OpenAI 호환 client(httpx) + structured.py 연동
