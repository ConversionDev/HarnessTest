"""ORCHESTRATOR (ad-sim-orchestrator) — 제어 흐름의 두뇌.

스포크(domains)를 contracts로 조립한다: ②생성 → ①시뮬 → analytics 집계 → ③캘리브 루프.
상태·Cascade(대표 3명 스크리닝→전체)·페르소나 팬아웃·재시도·비용 게이트(core.cost) 소유.

구현 단계(ADR-0002 §8): Phase 0/1 = plain async. 그래프 복잡도가 오르면 LangGraph 채택(강제 X).
현재는 Walking Skeleton 스텁(domains.simulation)을 감싸는 얇은 진입점.
"""

from app.orchestration.pipeline import run_simulation

__all__ = ["run_simulation"]
