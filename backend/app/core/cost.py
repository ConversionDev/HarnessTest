"""토큰 비용 미터링·상한 (FR-7.1~7.2, bake-off G3).

지금은 인메모리 카운터(스텁). Phase 3에서 Redis로 전역화.
모든 LLM 호출은 record()를 거쳐 일일 상한 초과 시 차단된다.
"""

from __future__ import annotations

from app.config import settings


class TokenBudgetExceeded(RuntimeError):
    """일일 토큰 상한 초과."""


_used = {"tokens": 0}


def record(tokens: int) -> None:
    _used["tokens"] += tokens
    if _used["tokens"] > settings.daily_token_limit:
        raise TokenBudgetExceeded(
            f"일일 토큰 상한 초과: {_used['tokens']} > {settings.daily_token_limit}"
        )


def used() -> int:
    return _used["tokens"]


def reset() -> None:
    _used["tokens"] = 0
