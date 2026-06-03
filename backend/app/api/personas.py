"""페르소나 풀 생성/관리 (요구사항 6절)."""

from fastapi import APIRouter, HTTPException

router = APIRouter(prefix="/api/personas", tags=["personas"])


@router.get("")
def list_personas() -> list[dict]:
    return []  # TODO: 페르소나 목록


@router.post("/generate")
def generate_personas() -> dict:
    raise HTTPException(501, "페르소나 생성 미구현")
