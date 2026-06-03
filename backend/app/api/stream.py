"""SSE 실시간 진행률 스트리밍 (요구사항 14-3)."""

import asyncio
import json

from fastapi import APIRouter
from fastapi.responses import StreamingResponse

router = APIRouter(prefix="/api/stream", tags=["stream"])


@router.get("/{simulation_id}")
async def stream_progress(simulation_id: str) -> StreamingResponse:
    """시뮬레이션 진행률 SSE 스트림 (Phase 1 스텁: 가짜 진행률 송출)."""

    async def event_generator():
        for pct in (0, 25, 50, 75, 100):
            payload = {
                "event": "progress",
                "simulation_id": simulation_id,
                "percent": pct,
            }
            yield f"data: {json.dumps(payload)}\n\n"
            await asyncio.sleep(0.2)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
