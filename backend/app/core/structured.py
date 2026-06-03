"""구조화 출력 헬퍼 — LLM 응답을 계약(Pydantic)으로 강제 + 실패 시 재생성.

bake-off G1(스키마 준수율 ≥98%)의 공용 장치. 모든 반응/분석 에이전트가 이걸 통해
JSON을 모델로 검증한다. 실제 LLM 호출 연동은 bake-off 단계에서 채운다.
"""

from __future__ import annotations

from typing import TypeVar

from pydantic import BaseModel

M = TypeVar("M", bound=BaseModel)


def parse(model: type[M], raw: str) -> M:
    """원시 JSON 문자열을 계약 모델로 검증. 실패 시 ValidationError."""
    return model.model_validate_json(raw)


# TODO(bake-off): call_structured(model, prompt, task, retries) — llm.py + cost.py 연동,
#                 ValidationError 시 재생성(최대 N회).
