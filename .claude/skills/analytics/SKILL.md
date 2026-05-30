---
name: analytics
description: 광고 시뮬레이터 결과 분석 및 시각화 구현 스킬. CTR/CVR/ROAS/VTR 지표 집계, Chart.js 데이터 변환, 키워드 빈도 추출, 분석 대시보드 API를 안내한다. "결과 분석 구현", "차트 데이터 생성", "지표 계산 코드", "대시보드 API", "워드클라우드 데이터", "ROAS 계산" 요청 시 반드시 이 스킬을 사용할 것.
---

## 목표
시뮬레이션 결과를 마케터가 즉시 이해할 수 있는 지표와 시각화 데이터로 변환한다.

## 지표 계산

```python
import pandas as pd
from collections import Counter
import re

BENCHMARK = {"vtr": 0.225, "ctr": 0.010, "cvr": 0.015, "roas": 175}
SUCCESS = {"vtr": 0.350, "ctr": 0.030, "cvr": 0.030, "roas": 300}

def calculate_metrics(results: list, virtual_ad_budget_usd: float) -> AdMetrics:
    df = pd.DataFrame([r["metrics"] for r in results])
    total = len(df)
    clicks = df["click_intent"].sum()
    purchases = df["purchase_intent"].sum()
    
    vtr = df["skip_at_second"].isna().sum() / total
    ctr = clicks / total
    cvr = purchases / clicks if clicks > 0 else 0.0
    
    avg_order_value_usd = 50  # 실제 서비스에서는 파라미터로 받음
    roas = (purchases * avg_order_value_usd / virtual_ad_budget_usd) * 100 if virtual_ad_budget_usd > 0 else 0
    
    return AdMetrics(
        vtr=vtr, ctr=ctr, cvr=cvr, roas=roas,
        verdict="pass" if ctr >= SUCCESS["ctr"] and vtr >= SUCCESS["vtr"] else "fail",
        top_keywords=extract_keywords(df["feedback_text"].tolist()),
        failed_reasons=extract_failed_reasons(df),
        persona_breakdown=df.groupby("mbti")["click_intent"].mean().to_dict()
    )

def extract_keywords(texts: list, top_n: int = 10) -> list[str]:
    words = []
    for text in texts:
        words.extend(re.findall(r'[가-힣]{2,}', str(text)))
    return [word for word, _ in Counter(words).most_common(top_n)]

def extract_failed_reasons(df: pd.DataFrame) -> list[str]:
    failed = df[df["click_intent"] == False]["feedback_text"].tolist()
    return extract_keywords(failed, top_n=5)
```

## Chart.js 데이터 변환

```python
def to_chart_js(metrics: AdMetrics) -> dict:
    return {
        "bar": {
            "labels": ["VTR", "CTR", "CVR"],
            "datasets": [
                {
                    "label": "시뮬레이션 결과",
                    "data": [metrics.vtr, metrics.ctr, metrics.cvr],
                    "backgroundColor": "#4CAF50"
                },
                {
                    "label": "업계 평균",
                    "data": [BENCHMARK["vtr"], BENCHMARK["ctr"], BENCHMARK["cvr"]],
                    "backgroundColor": "#FFC107"
                },
                {
                    "label": "성공 기준",
                    "data": [SUCCESS["vtr"], SUCCESS["ctr"], SUCCESS["cvr"]],
                    "backgroundColor": "#2196F3"
                }
            ]
        },
        "roas": {
            "value": metrics.roas,
            "benchmark": BENCHMARK["roas"],
            "success": SUCCESS["roas"]
        }
    }
```

## Spring Boot API 엔드포인트

```java
@GetMapping("/results/{simulationRunId}")
public ResponseEntity<AnalyticsReport> getReport(@PathVariable UUID simulationRunId) {
    AnalyticsReport report = analyticsService.generateReport(simulationRunId);
    return ResponseEntity.ok(report);
}
```

## 검증 체크리스트
- [ ] BENCHMARK + SUCCESS 기준이 응답에 항상 포함됨
- [ ] top_keywords가 feedback_text 기반으로 추출됨
- [ ] failed_reasons가 비클릭 페르소나의 텍스트에서 추출됨
- [ ] persona_breakdown이 MBTI별로 분류됨
- [ ] ROAS 계산에 virtual_ad_budget_usd 파라미터 사용
