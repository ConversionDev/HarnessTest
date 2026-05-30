---
name: cost-optimizer
description: 광고 시뮬레이터 Cascade 필터링 파이프라인 및 비용 최적화 구현 스킬. 대표 페르소나 3명 스크리닝 → 전체 시뮬레이션, Max Turns 제한, 토큰 비용 추적을 안내한다. "Cascade 파이프라인 구현", "비용 추적 코드", "스크리닝 필터 구현", "토큰 비용 계산", "Max Turns 설정" 요청 시 반드시 이 스킬을 사용할 것.
---

## 목표
30명 전체 시뮬레이션 전 3명 스크리닝으로 불필요한 비용을 90% 절감한다.

## 비용 제한 상수 (절대 변경 금지)

```python
# constants.py — 환경변수로 노출하지 말 것
MAX_TURNS_PER_AGENT = 5
REQUEST_TIMEOUT_SEC = 30
SCREENING_PERSONA_COUNT = 3
SCREENING_CTR_THRESHOLD = 0.01  # 1%
MAX_COST_PER_RUN_USD = 1.0
```

## Cascade 파이프라인

```python
from dataclasses import dataclass

@dataclass
class CascadeResult:
    passed: bool
    reason: str
    cost_report: CostReport
    simulation_results: list | None = None

async def run_cascade(ad_id: str, all_personas: list) -> CascadeResult:
    # 1단계: 대표 페르소나 3명 스크리닝
    rep_personas = [p for p in all_personas if p.is_representative][:SCREENING_PERSONA_COUNT]
    
    if len(rep_personas) < SCREENING_PERSONA_COUNT:
        raise ValueError(f"대표 페르소나가 {SCREENING_PERSONA_COUNT}명 미만입니다")
    
    screening_results = await run_batch(rep_personas, ad_id, phase="screening")
    screening_ctr = sum(1 for r in screening_results if r.click_intent) / len(screening_results)
    cost = calculate_cost(screening_results)
    
    if screening_ctr < SCREENING_CTR_THRESHOLD:
        return CascadeResult(
            passed=False,
            reason=f"스크리닝 CTR {screening_ctr:.1%} < 임계값 {SCREENING_CTR_THRESHOLD:.0%}",
            cost_report=cost
        )
    
    # 비용 한도 확인
    if cost.estimated_usd >= MAX_COST_PER_RUN_USD:
        raise CostLimitExceeded(f"비용 한도 ${MAX_COST_PER_RUN_USD} 초과")
    
    # 2단계: 전체 시뮬레이션
    full_results = await run_batch(all_personas, ad_id, phase="full")
    full_cost = calculate_cost(full_results)
    
    return CascadeResult(passed=True, reason="스크리닝 통과", 
                         cost_report=full_cost, simulation_results=full_results)
```

## 토큰 비용 추적

```python
import tiktoken

def calculate_cost(results: list) -> CostReport:
    enc = tiktoken.encoding_for_model("gpt-4o-mini")
    total_prompt = sum(r.token_usage.prompt for r in results)
    total_completion = sum(r.token_usage.completion for r in results)
    
    # gpt-4o-mini 요금 (2024 기준, 정기 업데이트 필요)
    cost_usd = (total_prompt * 0.00000015) + (total_completion * 0.00000060)
    
    return CostReport(
        total_tokens=total_prompt + total_completion,
        estimated_usd=cost_usd,
        model_breakdown={"gpt-4o-mini": total_prompt + total_completion}
    )
```

## 비용 로그 저장

```sql
CREATE TABLE cost_logs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    simulation_run_id UUID NOT NULL,
    phase           VARCHAR(20) NOT NULL,  -- 'screening' or 'full'
    total_tokens    INTEGER NOT NULL,
    estimated_usd   DECIMAL(10,6) NOT NULL,
    cascade_passed  BOOLEAN,
    created_at      TIMESTAMP DEFAULT NOW()
);
```

## 검증 체크리스트
- [ ] 상수값이 코드에 하드코딩 (환경변수 미노출)
- [ ] 스크리닝 실패 시 전체 시뮬레이션이 실행되지 않음
- [ ] 비용 로그가 screening/full 단계별로 분리 기록
- [ ] MAX_COST_PER_RUN_USD 초과 시 CostLimitExceeded 발생
