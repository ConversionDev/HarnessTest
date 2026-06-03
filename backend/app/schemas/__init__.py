"""공유 데이터 계약(SSOT) — Pydantic 모델.

여기 정의된 모델이 원본(SSOT)이며, contracts/*.schema.json 은
backend/scripts/export_contracts.py 로 이 모델에서 생성한다.
손으로 둘을 동기화하지 말 것.
"""

from app.schemas.ad import AdAnalysis
from app.schemas.persona import Persona
from app.schemas.reaction import Reaction
from app.schemas.result import SimulationResult

__all__ = ["AdAnalysis", "Persona", "Reaction", "SimulationResult"]
