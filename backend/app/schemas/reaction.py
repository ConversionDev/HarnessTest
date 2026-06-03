"""반응 출력 계약 (Reaction Contract) — SSOT.

요구사항 10-1 / 시뮬레이터_bakeoff_채점표.md §2 기준.
페르소나 1명 × 광고 1개에 대한 단일 반응의 고정 스키마.

이 Pydantic 모델이 원본(SSOT)이다. contracts/reaction.schema.json 은
scripts/export_contracts.py 로 여기서 생성하므로, 둘을 손으로 맞추지 말 것.
계약 변경 = PR 전원 리뷰 (contracts/README.md 규칙).
"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

# 스크롤 중 행동 (요구사항 10-1)
ScrollBehavior = Literal["pass", "pause_1sec", "pause_3sec", "stop_and_read"]
# 최종 취한 행동
ActionTaken = Literal["ignore", "screenshot", "click", "share"]


class Reaction(BaseModel):
    """페르소나 1명이 광고 1개를 봤을 때의 단일 반응.

    정수 점수 필드는 0~100, confidence 는 0.0~1.0.
    계약 외 필드는 금지(extra='forbid' → JSON Schema additionalProperties=false).
    """

    model_config = ConfigDict(extra="forbid")

    persona_id: str = Field(..., description="반응 주체 페르소나 ID")
    scroll_behavior: ScrollBehavior = Field(..., description="스크롤 중 행동")
    first_emotion: str = Field(..., description="첫 감정 1단어")

    click_intention: int = Field(..., ge=0, le=100, description="클릭 의향 0~100")
    purchase_intention: int = Field(..., ge=0, le=100, description="구매 의향 0~100")
    trust_score: int = Field(..., ge=0, le=100, description="신뢰도 0~100")
    memorability: int = Field(..., ge=0, le=100, description="기억 용이성 0~100")
    rejection_feeling: int = Field(..., ge=0, le=100, description="거부감 0~100")
    audience_fit: int = Field(..., ge=0, le=100, description="타깃 적합도 0~100")

    first_impression_text: str = Field(..., description="1~2문장, 일상 언어")
    main_concern: str | None = Field(
        default=None, description="구매를 망설이게 하는 것 (없으면 null)"
    )
    action_taken: ActionTaken = Field(..., description="최종 취한 행동")
    confidence: float = Field(
        ..., ge=0.0, le=1.0, description="이 반응에 대한 페르소나 본인의 확신도"
    )
