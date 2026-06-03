"""시뮬레이션 실행 (요구사항 10절)."""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.domains.simulation import get_simulation
from app.orchestration import run_simulation

router = APIRouter(prefix="/api/simulations", tags=["simulations"])


class CreateSimulationBody(BaseModel):
    ad_id: str = Field(default="AD_A", description="fixtures/ads.json 키 (AD_A|AD_B)")
    persona_ids: list[str] | None = Field(default=None, description="Phase 1 스텁: 무시됨")


@router.post("")
def create_simulation(body: CreateSimulationBody) -> dict:
    """Walking Skeleton: 스텁 반응 3건 생성 후 즉시 completed."""
    simulation_id = run_simulation(body.ad_id)
    return {
        "simulation_id": simulation_id,
        "status": "completed",
        "engine": "stub",
        "message": "Phase 1 스텁 — bake-off 엔진 연결 전",
    }


@router.get("/{simulation_id}")
def get_simulation_state(simulation_id: str) -> dict:
    payload = get_simulation(simulation_id)
    if payload is None:
        raise HTTPException(404, "시뮬레이션을 찾을 수 없음")
    return payload
