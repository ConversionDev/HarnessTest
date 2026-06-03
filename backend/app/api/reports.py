"""리포트 생성 & 조회 (요구사항 12절)."""

from fastapi import APIRouter, HTTPException

from app.services.stub_simulation import get_report

router = APIRouter(prefix="/api/reports", tags=["reports"])


@router.get("/{simulation_id}")
def get_simulation_report(simulation_id: str) -> dict:
    result = get_report(simulation_id)
    if result is None:
        raise HTTPException(404, "리포트를 찾을 수 없음 — simulation_id 확인")
    return result.model_dump()
