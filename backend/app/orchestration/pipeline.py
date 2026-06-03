"""시뮬레이션 파이프라인 (제어 흐름).

Phase 0/1: domains.simulation 스텁을 호출하는 plain 함수.
이후: VLM분석 → 페르소나빌더 → 반응평가 → analytics 집계를 core.registry로 조립,
      필요 시 LangGraph 그래프로 승격. api 라우터는 이 진입점만 의존하게 한다.
"""

from __future__ import annotations

from app.domains import simulation


def run_simulation(ad_id: str) -> str:
    """광고 1건 시뮬 실행 → simulation_id 반환. (현재 스텁 위임)"""
    return simulation.create_stub_simulation(ad_id)
