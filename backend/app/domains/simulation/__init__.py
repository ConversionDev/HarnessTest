"""simulation-engine ① — 페르소나별 광고 반응 평가 (bake-off 영역).

현재는 stub(인메모리 더미). bake-off 우승안을 여기에 merge하면 api 변경 없이 교체.
"""

from app.domains.simulation.stub import (
    create_stub_simulation,
    get_report,
    get_simulation,
)

__all__ = ["create_stub_simulation", "get_report", "get_simulation"]
