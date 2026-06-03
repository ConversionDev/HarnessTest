"""fixtures → DB 시드 (최초 1회)."""

from __future__ import annotations

import json
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import AdRecord, PersonaRecord
from app.schemas.ad import AdAnalysis
from app.schemas.persona import Persona

_REPO_ROOT = Path(__file__).resolve().parent.parent.parent.parent
_FIXTURES = _REPO_ROOT / "contracts" / "fixtures"


def seed_if_empty(db: Session) -> int:
    """비어 있으면 fixtures 로드. 삽입한 행 수 반환."""
    persona_count = db.scalar(select(func.count()).select_from(PersonaRecord)) or 0
    if persona_count > 0:
        return 0

    inserted = 0
    personas_path = _FIXTURES / "personas.json"
    if personas_path.exists():
        for raw in json.loads(personas_path.read_text(encoding="utf-8")):
            persona = Persona.model_validate(raw)
            db.add(
                PersonaRecord(
                    persona_id=persona.persona_id,
                    body=persona.model_dump(),
                    is_representative=persona.is_representative,
                )
            )
            inserted += 1

    ads_path = _FIXTURES / "ads.json"
    if ads_path.exists():
        ads = json.loads(ads_path.read_text(encoding="utf-8"))
        for ad in ads.values():
            analysis = AdAnalysis.model_validate(ad)
            db.add(AdRecord(ad_id=analysis.ad_id, body=analysis.model_dump()))
            inserted += 1

    db.commit()
    return inserted
