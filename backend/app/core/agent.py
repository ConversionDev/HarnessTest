"""Agent 프로토콜 — 모든 스포크 에이전트의 공통 규격 (확장성 토대).

규칙: 입력·출력은 contracts(Pydantic 모델). 내부 구현은 자유(bake-off 원칙).
새 에이전트 = 이 프로토콜 구현 + core.registry 등록 → orchestration이 조립.
"""

from __future__ import annotations

from typing import Protocol, runtime_checkable

from pydantic import BaseModel


@runtime_checkable
class Agent(Protocol):
    """계약 in → 계약 out 단일 단위."""

    name: str

    async def run(self, payload: BaseModel) -> BaseModel:
        """payload(계약)를 받아 결과(계약)를 반환. 부수효과는 어댑터(core)로."""
        ...
