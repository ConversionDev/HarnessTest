"""광고 분석 계약 (Ad Analysis Contract) — SSOT.

요구사항 8-2. 광고 입력(이미지/영상/URL)을 분석해 얻은 표준 구조이며,
반응 엔진의 입력이 된다. (VLM 이미지 추출은 후속 게이트 — 이 계약은 분석 *결과*
형태를 고정한다. 입력 유형이 달라도 최종 출력은 이 모양으로 표준화된다.)
"""

from pydantic import BaseModel, ConfigDict, Field


class AdAnalysis(BaseModel):
    """표준화된 광고 분석 결과."""

    model_config = ConfigDict(extra="forbid")

    ad_id: str = Field(..., description="광고 ID")
    headline: str = Field(..., description="메인 문구")
    cta: str = Field(..., description="행동 유도 문구")
    usp: list[str] = Field(..., description="핵심 소구점")
    emotional_tone: str = Field(..., description="비주얼/감정 톤")
    price_info: str | None = Field(default=None, description="가격 정보 (없으면 null)")
    target_demographic: str | None = Field(default=None, description="추정 타깃")
