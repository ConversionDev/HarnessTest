"""페르소나 계약 (Persona Contract) — SSOT.

요구사항 6절 / 작업순서 0.1. 시뮬레이션 입력 페르소나의 고정 스키마.
behavior_constraints 는 '성향 설명'이 아니라 '구체적 행동 규칙'으로 기술한다.
"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Gender = Literal["male", "female", "other"]
Level = Literal["low", "medium", "high"]
# 서사 앵커 유형 — 동질화 방지를 위해 집단 내 긍정/부정/중립을 의도적으로 섞는다.
AnchorType = Literal["positive", "negative", "neutral"]


class Demographics(BaseModel):
    """인구통계 (계층 1)."""

    model_config = ConfigDict(extra="forbid")

    age: int = Field(..., ge=0, le=120)
    gender: Gender
    region: str = Field(..., description="거주 지역")
    occupation: str = Field(..., description="직업")
    income_level: Level = Field(..., description="소득 수준")


class Psychographics(BaseModel):
    """심리통계 (계층 2) — 행동 예측 핵심 변수."""

    model_config = ConfigDict(extra="forbid")

    purchase_motivation: str = Field(..., description="주요 구매 동기")
    price_sensitivity: Level = Field(..., description="가격 민감도")
    ad_avoidance: float = Field(..., ge=0.0, le=1.0, description="광고 회피 성향 0~1")
    information_style: str = Field(..., description="정보 탐색 방식")


class Narrative(BaseModel):
    """서사적 컨텍스트 (계층 3) — 동질화 방지·응답 다양성."""

    model_config = ConfigDict(extra="forbid")

    anchor_type: AnchorType = Field(..., description="서사 앵커 유형 (다양성 균형용)")
    recent_experience: str = Field(..., description="최근 관련 경험")
    current_pain_point: str = Field(..., description="현재 고민/불편")
    ad_repellent_words: list[str] = Field(
        default_factory=list, description="거부감 유발 표현"
    )


class Persona(BaseModel):
    """시뮬레이션 입력 페르소나."""

    model_config = ConfigDict(extra="forbid")

    persona_id: str = Field(..., description="페르소나 ID")
    demographics: Demographics
    psychographics: Psychographics
    narrative: Narrative
    behavior_constraints: list[str] = Field(
        ..., description="구체적 행동 규칙 (성향 설명 금지, 행동으로 기술)"
    )
    weight: float = Field(default=1.0, ge=0.0, le=1.0, description="집계 가중치")
    is_representative: bool = Field(
        default=False, description="대표(스크리닝) 페르소나 여부"
    )
