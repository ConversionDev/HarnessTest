"""리포트 생성 & 조회 (요구사항 12절)."""
from fastapi import APIRouter, HTTPException

router = APIRouter(prefix="/api/reports", tags=["reports"])


@router.get("/{simulation_id}")
def get_report(simulation_id: str) -> dict:
    raise HTTPException(501, "리포트 조회 미구현")
