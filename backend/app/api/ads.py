"""광고 업로드 & 분석 (요구사항 8절)."""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.db.models import AdRecord
from app.schemas.ad import AdAnalysis

router = APIRouter(prefix="/api/ads", tags=["ads"])


def _to_ad(row: AdRecord) -> AdAnalysis:
    return AdAnalysis.model_validate(row.body)


@router.get("")
def list_ads(db: Session = Depends(get_db)) -> list[AdAnalysis]:
    rows = db.scalars(select(AdRecord).order_by(AdRecord.ad_id)).all()
    return [_to_ad(r) for r in rows]


@router.get("/{ad_id}")
def get_ad(ad_id: str, db: Session = Depends(get_db)) -> AdAnalysis:
    row = db.get(AdRecord, ad_id)
    if row is None:
        raise HTTPException(404, f"광고 없음: {ad_id}")
    return _to_ad(row)


@router.post("", status_code=201)
def create_ad(ad: AdAnalysis, db: Session = Depends(get_db)) -> AdAnalysis:
    if db.get(AdRecord, ad.ad_id):
        raise HTTPException(409, f"이미 존재: {ad.ad_id}")
    row = AdRecord(ad_id=ad.ad_id, body=ad.model_dump())
    db.add(row)
    db.commit()
    db.refresh(row)
    return _to_ad(row)
