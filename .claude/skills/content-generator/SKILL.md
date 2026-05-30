---
name: content-generator
description: 광고 시뮬레이터 콘텐츠 자동 생성 구현 스킬. 시뮬레이션 결과 기반 광고 카피 생성, A/B 테스트 변형 자동화, 고성과 키워드 활용을 안내한다. "카피 생성 코드", "광고 문구 자동화", "A/B 변형 생성", "콘텐츠 최적화 구현", "카피라이팅 LangChain" 요청 시 반드시 이 스킬을 사용할 것.
---

## 목표
시뮬레이션에서 실패한 이유를 반영하여 성과가 높을 카피 변형을 자동 생성한다.

## LangChain 카피 생성 파이프라인

```python
from langchain_openai import ChatOpenAI
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.output_parsers import PydanticOutputParser
from pydantic import BaseModel
import uuid

class CopyVariant(BaseModel):
    copy_id: str = str(uuid.uuid4())
    text: str
    target_persona: str
    predicted_ctr_boost: str  # 예: "+0.5%p"
    rationale: str            # failed_reasons 중 어떤 것을 어떻게 해소했는지 명시

class CopyResponse(BaseModel):
    variants: list[CopyVariant]

COPY_PROMPT = ChatPromptTemplate.from_template("""
당신은 데이터 기반 광고 카피라이터입니다.

[원본 광고 기획안]
{ad_brief}

[시뮬레이션 인사이트]
- 잘 반응한 키워드: {top_keywords}
- 실패 이유 (반드시 반영): {failed_reasons}
- 가장 잘 반응한 페르소나: {best_persona} (이 사람의 말투와 가치관 반영)

[요청]
{copy_type} 카피 {variants_count}개를 생성하세요.

규칙:
1. 각 변형은 실질적인 차별점이 있어야 합니다 (단어 1개 교체는 변형이 아님)
2. failed_reasons 중 최소 1개를 각 변형에서 해소해야 합니다
3. rationale에 어떤 failed_reason을 어떻게 해소했는지 명시하세요

{format_instructions}
""")

def generate_copy_variants(insights: SimulationInsights, copy_type: str = "headline", 
                            variants_count: int = 3) -> list[CopyVariant]:
    parser = PydanticOutputParser(pydantic_object=CopyResponse)
    llm = ChatOpenAI(model="gpt-4o", temperature=0.7)
    chain = COPY_PROMPT | llm | parser
    
    result = chain.invoke({
        "ad_brief": insights.ad_brief,
        "top_keywords": ", ".join(insights.top_keywords),
        "failed_reasons": ", ".join(insights.failed_reasons),
        "best_persona": insights.best_performing_persona,
        "copy_type": copy_type,
        "variants_count": variants_count,
        "format_instructions": parser.get_format_instructions()
    })
    return result.variants
```

## FastAPI 엔드포인트

```python
@router.post("/copy/generate", response_model=CopyResponse)
async def generate_copy(request: CopyRequest):
    insights = await get_simulation_insights(request.simulation_run_id)
    variants = generate_copy_variants(insights, request.copy_type, request.variants_count)
    return CopyResponse(variants=variants)
```

## 카피 품질 기준

| 기준 | 설명 |
|------|------|
| 차별성 | 변형들 간 의미 있는 차이 (헤드라인 각도, 감정 소구, CTA 방식 등) |
| failed_reasons 반영 | 적어도 1개의 실패 이유를 각 변형에서 해소 |
| 페르소나 언어 | best_persona의 말투와 가치관이 카피 톤에 반영됨 |
| 구체성 | 추상적 표현 대신 수치나 구체적 혜택 포함 |

## 검증 체크리스트
- [ ] 3개 변형이 실질적으로 다름 (헤드라인 각도 또는 감정 소구가 다름)
- [ ] 각 변형의 rationale에 failed_reasons 반영 명시
- [ ] best_performing_persona의 톤 반영 확인
- [ ] platform-automation-dev에게 최종 카피 전달 경로 확인
