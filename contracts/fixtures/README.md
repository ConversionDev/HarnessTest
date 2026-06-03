# contracts/fixtures/ — 공통 픽스처 (bake-off · 프론트 공유)

bake-off 채점과 프론트 Mock이 **같은 입력 데이터**를 쓰도록 고정한 셋. 실제 페르소나 풀이
아니라 **테스트 셋**이므로, 통계적 대표성보다 **변별력(다양성)** 에 최적화했다.

## personas.json — 10명, 앵커 균형
- `narrative.anchor_type` 로 **긍정 3 / 부정 3 / 중립 4** 를 의도적으로 섞었다.
  → 채점표 Q1(분산>15)·Q2(부정비율 15~25%)·Q4(A/B 변별)를 측정 가능하게 함.
- 연령·성별·소득·직업을 퍼뜨림. `is_representative: true` 3명(P_01·P_02·P_03)은
  Cascade 1차 스크리닝용 대표 페르소나.
- 전원 `persona.schema.json` 으로 검증된다(export 스크립트).

## ads.json — A/B 쌍 (정답 우열 고정)
- **A (강):** 명확한 가치 + 가격 + 무료 반품(신뢰요소).
- **B (약):** 과장어("세계 최초/혁신적/완벽한" = 여러 페르소나의 `ad_repellent_words`) + 가격 없음.
- **Ground truth: A > B.** Q4(A/B 변별)는 시뮬레이터가 이 방향을 맞히는지로 채점한다.

## 검증
```
uv run python backend/scripts/export_contracts.py
# → personas/ads 가 계약(persona/ad schema)에 맞는지 자동 검증
```
