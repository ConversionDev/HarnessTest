"""시뮬레이션 실행 (요구사항 10절)."""
from fastapi import APIRouter, HTTPException

router = APIRouter(prefix="/api/simulations", tags=["simulations"])


@router.post("")
def create_simulation() -> dict:
    raise HTTPException(501, "시뮬레이션 실행 미구현")


@router.get("/{simulation_id}")
def get_simulation(simulation_id: str) -> dict:
    raise HTTPException(501, "시뮬레이션 상태 조회 미구현")
