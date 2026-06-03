"""AI 광고 시뮬레이터 — FastAPI 진입점.

요구사항 문서 14-1 아키텍처의 API Gateway 골격.
도메인 라우터를 등록하고 Next.js 프런트와의 CORS를 허용한다.
"""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.api import ads, personas, reports, simulations, stream
from app.config import settings
from app.db import SessionLocal, seed_if_empty

_log = logging.getLogger("uvicorn.error")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # DB가 없거나 아직 마이그레이션 전이어도 앱은 떠야 한다.
    # (Walking Skeleton은 인메모리 스텁으로 동작 — persona/ad CRUD만 DB 필요)
    try:
        with SessionLocal() as db:
            seeded = seed_if_empty(db)
        if seeded:
            _log.info("fixtures 시드 완료: %d행", seeded)
    except Exception as exc:  # noqa: BLE001
        _log.warning("fixtures 시드 건너뜀 (DB 미가용/미마이그레이션): %s", exc)
    yield


app = FastAPI(
    title="AI 광고 시뮬레이터 API",
    version="0.1.0",
    description="페르소나 기반 광고 효율 시뮬레이션 (CTR/CVR/ROAS/VTR 예측)",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.frontend_origin],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(ads.router)
app.include_router(personas.router)
app.include_router(simulations.router)
app.include_router(reports.router)
app.include_router(stream.router)


@app.get("/health")
def health() -> dict:
    db_ok = False
    try:
        with SessionLocal() as db:
            db.execute(text("SELECT 1"))
            db_ok = True
    except Exception:
        pass
    return {
        "status": "ok" if db_ok else "degraded",
        "service": "ad-simulator-api",
        "version": app.version,
        "database": "ok" if db_ok else "unavailable",
    }
