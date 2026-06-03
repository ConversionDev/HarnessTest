# 시퀀스 다이어그램 — 런타임 아키텍처 흐름

로그인 → 시뮬레이션 → 실시간 로그의 제어·데이터 흐름. (`⏳` = 계획 단계)
> 전체 구조 설명은 [루트 README](../../README.md), 결정 근거는 [ADR](../adr/).

```mermaid
sequenceDiagram
    actor U as 사용자
    participant W as web · Next.js
    participant J as auth · Java/Spring (⏳P2)
    participant A as api · FastAPI
    participant O as Orchestrator
    participant N as 에이전트 노드
    participant DB as PostgreSQL

    rect rgb(235,245,255)
    Note over U,DB: ❶ 로그인 (Java 전담 · auth 스키마)
    U->>W: 아이디 / 비밀번호
    W->>J: POST /api/auth/login
    J->>DB: auth_schema.users 비밀번호 해시 검증
    J-->>W: JWT 발급 (sub, roles, exp)
    end

    rect rgb(240,255,240)
    Note over U,DB: ❷ 시뮬레이션 (Python · 경량 CQRS)
    U->>W: 광고 이미지 + "20대 타겟 시뮬 돌려줘"
    W->>A: POST /api/v1/simulations (+ JWT)
    A->>A: JWT 서명만 검증 (무상태, Java DB 조회 X) → user_id
    A->>O: 파이프라인 실행 (State 생성)
    O->>N: 1) VLM 분석 (이미지→JSON)
    N->>DB: agent_logs append "VLM 완료"
    O->>N: 2) 페르소나 빌더
    N->>DB: agent_logs append "페르소나 생성"
    O->>N: 3) 반응 평가 (페르소나별 팬아웃)
    N->>DB: agent_logs append + simulation_results
    O-->>A: 집계 결과 (지표 + 신뢰구간)
    A-->>W: 예측 리포트
    end

    rect rgb(255,250,235)
    Note over W,DB: ❸ 실시간 로그 (Query · 메인 연산과 분리)
    W->>A: GET /api/stream (SSE 구독)
    A->>DB: agent_logs 조회
    A-->>W: 진행 타임라인 push ("VLM 분석 중…")
    end
```

**핵심**
- Java ↔ Python 물리 결합 0 — **JWT 토큰 규격(`contracts/token.schema.json` ⏳P2)** 으로만 소통.
- 무거운 시뮬 연산 중에도 `agent_logs`(append-only) + SSE로 진행 상황을 막힘없이 조회(경량 CQRS).
- 단일 Postgres, `auth`/`app` 스키마 격리 + 최소권한.
