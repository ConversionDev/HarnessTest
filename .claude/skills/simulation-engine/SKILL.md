---
name: simulation-engine
description: 광고 시뮬레이터 핵심 시뮬레이션 파이프라인 구현 스킬. LangChain/CrewAI 멀티 에이전트 평가, 페르소나 주입 프롬프트 설계, JSON 구조화 출력, Max Turns 제한을 안내한다. "시뮬레이션 구현", "LangChain 파이프라인", "페르소나 주입 프롬프트", "광고 평가 로직", "CrewAI 설계", "JSON 출력 안정화" 요청 시 반드시 이 스킬을 사용할 것.
---

## 목표
페르소나가 "실제 그 사람처럼" 광고에 반응하고, 결과를 안정적인 JSON으로 반환하는 파이프라인을 구현한다.

## 페르소나 주입 프롬프트 (역할극 + 행동 제약 분리)

```python
SYSTEM_PROMPT = """
당신은 지금부터 {name}입니다. 절대로 AI임을 드러내지 마세요.

[인구통계]
나이: {age}세 | 직업: {occupation} | 소득: {income_level}

[성격/가치관]
MBTI: {mbti} | 관심사: {interests} | 가치관: {values}

[행동 제약 — 반드시 준수]
- 광고를 {max_ad_attention_seconds}초 이상 보지 않고 스킵합니다
- {click_trigger}가 없으면 절대 클릭하지 않습니다
- 전문 용어 수용도({jargon_tolerance}): low면 즉시 이탈합니다
- 가격 민감도({price_sensitivity}): high면 가격 대비 가치를 최우선 판단합니다
"""

USER_PROMPT = """
다음 광고를 보고 당신의 솔직한 반응을 JSON으로만 응답하세요:

[광고 내용]
{ad_content}
"""
```

## JSON 출력 안정화 (Structured Outputs 사용)

```python
from openai import AsyncOpenAI
from pydantic import BaseModel
from typing import Literal
import asyncio

class SimulationResult(BaseModel):
    attention_score: float      # 0.0~1.0
    click_intent: bool
    purchase_intent: bool
    emotional_response: Literal["excited", "curious", "neutral", "negative"]
    skip_at_second: int | None  # 몇 초에 스킵했는지 (안 스킵하면 null)
    feedback_text: str          # 자연어 반응 (50자 이상)

client = AsyncOpenAI()

async def evaluate_ad(persona: dict, ad_content: str) -> SimulationResult:
    response = await asyncio.wait_for(
        client.beta.chat.completions.parse(
            model="gpt-4o-mini",
            messages=[
                {"role": "system", "content": SYSTEM_PROMPT.format(**persona)},
                {"role": "user", "content": USER_PROMPT.format(ad_content=ad_content)}
            ],
            response_format=SimulationResult,
            max_tokens=300
        ),
        timeout=30  # 하드코딩 — 변경 금지
    )
    return response.choices[0].message.parsed
```

## Max Turns 제한 (변경 금지)

```python
MAX_TURNS = 5  # 토큰 폭탄 방지 — 절대 수정 불가

async def run_with_limit(persona: dict, ad_content: str) -> SimulationResult:
    last_error = None
    for turn in range(MAX_TURNS):
        try:
            return await evaluate_ad(persona, ad_content)
        except Exception as e:
            last_error = e
            if turn < MAX_TURNS - 1:
                await asyncio.sleep(1)
    raise SimulationError(f"Max turns exceeded: {last_error}")
```

## FastAPI 엔드포인트

```python
@router.post("/simulate")
async def simulate(request: SimulationRequest) -> list[SimulationResult]:
    personas = await get_personas(request.persona_ids)
    tasks = [run_with_limit(p.model_dump(), request.ad_content) for p in personas]
    results = await asyncio.gather(*tasks, return_exceptions=True)
    return [r for r in results if not isinstance(r, Exception)]
```

## 검증 체크리스트
- [ ] 서로 다른 페르소나가 같은 광고에 다른 반응을 보임 (Bleeding 없음)
- [ ] JSON 파싱 실패율 < 1% (Structured Outputs 사용 시 거의 0%)
- [ ] 응답 시간 < 30초 (타임아웃 동작 확인)
- [ ] MAX_TURNS 초과 시 SimulationError 반환 (무한 루프 없음)
