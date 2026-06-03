"""Walking Skeleton용 인메모리 스텁 시뮬레이션 (Phase 1).

bake-off 엔진 채택 전까지 fixtures 기반 더미 반응·집계를 반환한다.
"""

from __future__ import annotations

import uuid
from statistics import mean, pstdev

from app.schemas.reaction import Reaction
from app.schemas.result import MetricInterval, SegmentInsight, SimulationResult

_STORE: dict[str, dict] = {}

# fixtures/README 앵커 3명 — 프론트 Mock과 동일 톤
_STUB_REACTIONS: list[Reaction] = [
    Reaction.model_validate(
        {
            "persona_id": "P_01",
            "scroll_behavior": "pause_3sec",
            "first_emotion": "호기심",
            "click_intention": 62,
            "purchase_intention": 38,
            "trust_score": 55,
            "memorability": 70,
            "rejection_feeling": 18,
            "audience_fit": 66,
            "first_impression_text": (
                "여름에 시원해 보여서 눈길이 갔어요. "
                "근데 가격이 안 보여서 살지는 좀 망설여지네요."
            ),
            "main_concern": "가격 정보가 없어서 실제 구매까지는 고민됨",
            "action_taken": "screenshot",
            "confidence": 0.72,
        }
    ),
    Reaction.model_validate(
        {
            "persona_id": "P_02",
            "scroll_behavior": "pass",
            "first_emotion": "무관심",
            "click_intention": 24,
            "purchase_intention": 12,
            "trust_score": 40,
            "memorability": 33,
            "rejection_feeling": 55,
            "audience_fit": 30,
            "first_impression_text": "광고 같아서 그냥 넘겼어요. 저랑은 상관없어 보여요.",
            "main_concern": "나와 관련 없는 광고로 느껴짐",
            "action_taken": "ignore",
            "confidence": 0.81,
        }
    ),
    Reaction.model_validate(
        {
            "persona_id": "P_03",
            "scroll_behavior": "stop_and_read",
            "first_emotion": "끌림",
            "click_intention": 84,
            "purchase_intention": 61,
            "trust_score": 70,
            "memorability": 78,
            "rejection_feeling": 9,
            "audience_fit": 88,
            "first_impression_text": "딱 제가 찾던 느낌이에요. 후기까지 보고 싶어서 눌러봤어요.",
            "main_concern": None,
            "action_taken": "click",
            "confidence": 0.69,
        }
    ),
]


def _aggregate(ad_id: str, reactions: list[Reaction]) -> SimulationResult:
    clicks = [r.click_intention for r in reactions]
    purchases = [r.purchase_intention for r in reactions]
    fits = [r.audience_fit for r in reactions]
    std = pstdev(clicks) if len(clicks) > 1 else 0.0
    ctr = mean(clicks)
    margin = max(8.0, std * 0.6)

    def interval(vals: list[int | float]) -> MetricInterval:
        m = mean(vals)
        return MetricInterval(
            point=round(m, 1),
            lower=round(m - margin, 1),
            upper=round(m + margin, 1),
        )

    negative = sum(1 for c in clicks if c < 40) / len(clicks) * 100

    return SimulationResult(
        ad_id=ad_id,
        n_personas=len(reactions),
        ctr_prediction=interval(clicks),
        purchase_intent=interval(purchases),
        audience_fit=interval(fits),
        rejection_rate=round(negative, 1),
        confidence_score=round(mean(r.confidence for r in reactions), 2),
        std_deviation=round(std, 1),
        segment_insights=[
            SegmentInsight(
                segment="샘플 집단 A",
                avg_score=ctr,
                key_reason="가격·혜택 가시성이 관심을 좌우",
            ),
        ],
    )


def create_stub_simulation(ad_id: str) -> str:
    simulation_id = str(uuid.uuid4())
    reactions = list(_STUB_REACTIONS)
    result = _aggregate(ad_id, reactions)
    _STORE[simulation_id] = {
        "ad_id": ad_id,
        "status": "completed",
        "reactions": reactions,
        "result": result,
    }
    return simulation_id


def get_simulation(simulation_id: str) -> dict | None:
    row = _STORE.get(simulation_id)
    if not row:
        return None
    return {
        "simulation_id": simulation_id,
        "ad_id": row["ad_id"],
        "status": row["status"],
        "reactions": [r.model_dump() for r in row["reactions"]],
    }


def get_report(simulation_id: str) -> SimulationResult | None:
    row = _STORE.get(simulation_id)
    if not row:
        return None
    return row["result"]
