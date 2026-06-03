"""페르소나 풀 생성/관리 (요구사항 6절)."""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.db.models import PersonaRecord
from app.schemas.persona import Persona

router = APIRouter(prefix="/api/personas", tags=["personas"])


def _to_persona(row: PersonaRecord) -> Persona:
    return Persona.model_validate(row.body)


@router.get("")
def list_personas(db: Session = Depends(get_db)) -> list[Persona]:
    rows = db.scalars(select(PersonaRecord).order_by(PersonaRecord.persona_id)).all()
    return [_to_persona(r) for r in rows]


@router.get("/representative")
def list_representative_personas(db: Session = Depends(get_db)) -> list[Persona]:
    rows = db.scalars(
        select(PersonaRecord)
        .where(PersonaRecord.is_representative.is_(True))
        .order_by(PersonaRecord.persona_id)
    ).all()
    return [_to_persona(r) for r in rows]


@router.get("/{persona_id}")
def get_persona(persona_id: str, db: Session = Depends(get_db)) -> Persona:
    row = db.get(PersonaRecord, persona_id)
    if row is None:
        raise HTTPException(404, f"페르소나 없음: {persona_id}")
    return _to_persona(row)


@router.post("", status_code=201)
def create_persona(persona: Persona, db: Session = Depends(get_db)) -> Persona:
    if db.get(PersonaRecord, persona.persona_id):
        raise HTTPException(409, f"이미 존재: {persona.persona_id}")
    row = PersonaRecord(
        persona_id=persona.persona_id,
        body=persona.model_dump(),
        is_representative=persona.is_representative,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return _to_persona(row)


@router.post("/generate")
def generate_personas() -> dict:
    raise HTTPException(
        501,
        "LLM 페르소나 생성 미구현 — POST /api/personas 또는 fixtures 시드",
    )
