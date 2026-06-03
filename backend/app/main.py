"""AI 광고 시뮬레이터 — FastAPI 진입점.

요구사항 문서 14-1 아키텍처의 API Gateway 골격.
도메인 라우터를 등록하고 Next.js 프런트와의 CORS를 허용한다.
"""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import ads, personas, reports, simulations, stream
from app.config import settings

app = FastAPI(
    title="AI 광고 시뮬레이터 API",
    version="0.1.0",
    description="페르소나 기반 광고 효율 시뮬레이션 (CTR/CVR/ROAS/VTR 예측)",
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
    return {"status": "ok", "service": "ad-simulator-api", "version": app.version}
