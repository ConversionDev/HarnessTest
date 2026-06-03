# docs/ — 문서 인덱스

흩어져 있던 기획·명세·결정 문서를 한곳에서 관리한다.
(`CLAUDE.md`는 Claude Code가 루트에서 읽으므로 루트 유지. 각 폴더의 `README.md`는 코드와 함께 두는 co-located 문서라 그대로 둔다.)

## 구조

```
docs/
├── adr/           아키텍처 결정 기록 (왜 이렇게 정했나)
├── requirements/  요구사항·데이터·참고자료
└── planning/      실행 로드맵·팀 운영·bake-off
```

## ADR (Architecture Decision Records)
- [0001 — 기술 스택 및 데이터·인프라 결정](adr/0001-기술스택-데이터-인프라.md)

## requirements/
- [요구사항(예시)](requirements/요구사항(예시).md) — SRS 종합
- [데이터 목록](requirements/광고시뮬레이터_데이터목록.md)
- [참고자료](requirements/참고자료.md)

## planning/
- [**작업 현황 (체크리스트)**](planning/작업현황.md) — 픽스·Phase·팀 결정 한곳
- [작업 순서 (로드맵)](planning/광고시뮬레이터_작업순서.md) — Phase 0~5
- [팀 역할분담 제안서](planning/팀_역할분담_제안서.md) — ① bake-off → 2-2-2
- [시뮬레이터 bake-off 채점표](planning/시뮬레이터_bakeoff_채점표.md) — Gate/품질 채점

## 코드 옆에 두는 문서 (이동하지 않음)
- 루트 `CLAUDE.md` · `backend/README.md` · `frontend/README.md` · `contracts/README.md` · `contracts/fixtures/README.md`
