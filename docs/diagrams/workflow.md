# 워크플로우 — 에이전트 파이프라인 (오케스트레이터 패턴)

오케스트레이터가 스포크를 `contracts` 규격으로 조립. 스포크끼리 직접 호출 ❌.
(`⏳`·점선 = 계획 단계) > 역할 설명은 [루트 README](../../README.md).

```mermaid
flowchart TD
    IN([광고 입력 + 타겟 조건]):::io --> O{Orchestrator<br/>State 제어·팬아웃·비용게이트}:::orch

    O -->|1| PB[페르소나 빌더<br/>domains/personas]:::spoke
    O -->|2| VLM[VLM 분석 · 이미지→JSON<br/>domains/simulation ⏳P4]:::plan
    PB --> RE[반응 평가 · 페르소나별<br/>domains/simulation]:::spoke
    VLM --> RE
    RE --> AG[집계·지표<br/>domains/analytics<br/>CTR/CVR/ROAS + 신뢰구간]:::spoke
    AG --> RES([결과 리포트]):::io

    PB -. 각 단계 .-> LOG[(agent_logs<br/>append-only)]:::data
    VLM -.-> LOG
    RE -.-> LOG
    LOG -. SSE .-> UI([웹 로그 타임라인]):::io

    RES --> FB{③ 캠페인 피드백}:::orch
    FB -->|저성과 소재 재생산| GEN[② 콘텐츠 생성<br/>domains/content ⏳P2]:::plan
    GEN --> O
    FB -->|소액 집행 → 실측| GND[grounding · 가상 vs 실제<br/>캘리브레이션 ⏳P3]:::plan
    GND --> AG

    classDef io fill:#eef,stroke:#88a
    classDef orch fill:#ffe9c7,stroke:#d8a24a
    classDef spoke fill:#e7f6ff,stroke:#4FC3F7
    classDef data fill:#eee,stroke:#999
    classDef plan stroke-dasharray:4,fill:#f7f7f7,stroke:#aaa
```

**핵심**
- **루프**(파이프라인 아님): 결과 → ③ 피드백 → ② 재생산 / grounding 캘리브 → 다시 입력·집계.
- 에이전트 추가 = `contracts/<x>` + `domains/<x>/`(`core.agent`) + `core.registry` 등록 → 오케스트레이터가 자동 조립(타 코드 무수정).
- 현재 구현: 반응 평가는 `domains/simulation/stub.py`(더미). bake-off 우승안으로 교체.
