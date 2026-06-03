"""집계/예측 결과 계약 (Simulation Result Contract) — SSOT.

요구사항 12 / FR-4. 지표는 점 값이 아니라 불확실성 구간(신뢰구간)으로 제시한다.
"""

from pydantic import BaseModel, ConfigDict, Field


class MetricInterval(BaseModel):
    """점 추정 + 불확실성 구간 (점 값 금지, 범위로 제시)."""

    model_config = ConfigDict(extra="forbid")

    point: float = Field(..., description="점 추정값")
    lower: float = Field(..., description="신뢰구간 하한")
    upper: float = Field(..., description="신뢰구간 상한")


class SegmentInsight(BaseModel):
    """집단별 반응 차이 + 정성 인사이트('왜')."""

    model_config = ConfigDict(extra="forbid")

    segment: str = Field(..., description="집단 (예: 20대 남성)")
    avg_score: float = Field(..., description="해당 집단 평균 점수")
    key_reason: str = Field(..., description="정성 인사이트 (왜)")


class SimulationResult(BaseModel):
    """광고 1개에 대한 집단 반응 집계·예측."""

    model_config = ConfigDict(extra="forbid")

    ad_id: str = Field(..., description="대상 광고 ID")
    n_personas: int = Field(..., ge=1, description="집계 대상 페르소나 수")
    ctr_prediction: MetricInterval = Field(
        ..., description="예측 클릭률 점수(0~100) + 신뢰구간"
    )
    purchase_intent: MetricInterval = Field(..., description="구매 전환 점수 + 신뢰구간")
    audience_fit: MetricInterval = Field(..., description="타깃 적합도 + 신뢰구간")
    rejection_rate: float = Field(..., ge=0, le=100, description="거부감 비율 %")
    confidence_score: float = Field(..., ge=0.0, le=1.0, description="예측 신뢰도")
    std_deviation: float = Field(..., ge=0, description="응답 표준편차(동질화 지표)")
    segment_insights: list[SegmentInsight] = Field(
        default_factory=list, description="집단별 인사이트"
    )
