"""에이전트 등록부 — orchestration이 이름으로 에이전트를 조립한다.

스포크는 자신을 register()로 등록만 하면 orchestration이 다른 코드 수정 없이 사용.
"""

from __future__ import annotations

from app.core.agent import Agent

_REGISTRY: dict[str, Agent] = {}


def register(agent: Agent) -> Agent:
    if agent.name in _REGISTRY:
        raise ValueError(f"이미 등록된 에이전트: {agent.name}")
    _REGISTRY[agent.name] = agent
    return agent


def get(name: str) -> Agent:
    return _REGISTRY[name]


def all_agents() -> dict[str, Agent]:
    return dict(_REGISTRY)
