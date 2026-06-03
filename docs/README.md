# docs/ — 문서 인덱스

기획·명세·결정·다이어그램을 한곳에서 관리한다.
전체 구조의 단일 가이드는 **[루트 README](../README.md)** 다. (`CLAUDE.md`는 Claude Code가 루트에서 읽으므로 루트 유지)

## 구조
```
docs/
├── adr/           아키텍처 결정 기록 (왜 이렇게 정했나)
├── diagrams/      mermaid 다이어그램 (흐름·워크플로우)
├── requirements/  요구사항·데이터·참고자료
└── planning/      실행 로드맵·팀 운영·bake-off·현황
```

## ADR (결정 기록)
- [0001 — 기술 스택 및 데이터·인프라](adr/0001-기술스택-데이터-인프라.md)
- [0002 — polyglot 경계·역할 레이어·인증·로깅](adr/0002-polyglot-역할레이어-인증-로깅.md)

## diagrams
- [**아키텍처** (SVG)](diagrams/architecture.svg) — 전체 구조도 (확장 없이 어디서나 렌더)
- [시퀀스 (mermaid)](diagrams/sequence.md) — 런타임 흐름: 로그인→시뮬→실시간 로그
- [워크플로우 (mermaid)](diagrams/workflow.md) — 에이전트 파이프라인·루프
> mermaid(.md)는 GitHub 자동 렌더 / Cursor·VS Code는 `Markdown Preview Mermaid Support` 확장 + 미리보기(Ctrl+Shift+V).

## requirements/
- [요구사항(예시)](requirements/요구사항(예시).md) — SRS 종합
- [데이터 목록](requirements/광고시뮬레이터_데이터목록.md)
- [참고자료](requirements/참고자료.md)

## planning/
- [**작업 현황 (체크리스트)**](planning/작업현황.md) — 픽스·Phase·팀 결정 한곳
- [작업 순서 (로드맵)](planning/광고시뮬레이터_작업순서.md) — Phase 0~5
- [팀 역할분담 제안서](planning/팀_역할분담_제안서.md) — ① bake-off → 2-2-2
- [bake-off 채점표](planning/시뮬레이터_bakeoff_채점표.md) — Gate/품질 채점

## 코드 옆에 두는 문서 (co-located, 이동 안 함)
- 루트 `README.md`(가이드)·`CLAUDE.md` · `backend/README.md` · `contracts/README.md` · `contracts/fixtures/README.md` · `infra/README.md`
