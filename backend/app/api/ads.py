"""광고 업로드 & 분석 (요구사항 8절)."""

from fastapi import APIRouter, HTTPException

router = APIRouter(prefix="/api/ads", tags=["ads"])


@router.get("")
def list_ads() -> list[dict]:
    return []  # TODO: 업로드된 광고 분석 결과 목록


@router.post("", status_code=201)
def create_ad() -> dict:
    raise HTTPException(501, "광고 업로드/Vision 분석 미구현")
