"""bake-off 제출물(*.jsonl) 자동 채점 — 시뮬레이터_bakeoff_채점표.md §3.

실행 (저장소 루트):
    uv run python backend/scripts/score_bakeoff.py results_alice.jsonl
    uv run python backend/scripts/score_bakeoff.py --smoke contracts/reaction.example.json

jsonl 1줄 형식: Reaction 필드 + bake-off 메타(계약 외, 채점용):
    persona_id, ad_id (AD_A|AD_B), run (0..N-1), cost_usd (선택)
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from statistics import mean, pstdev
from typing import Any

_BACKEND_DIR = Path(__file__).resolve().parent.parent
_REPO_ROOT = _BACKEND_DIR.parent
_FIXTURES = _REPO_ROOT / "contracts" / "fixtures"

sys.path.insert(0, str(_BACKEND_DIR))

from app.config import settings  # noqa: E402
from app.schemas.reaction import Reaction  # noqa: E402

# 채점표 §3 기본값 (팀 합의 전 — CLI로 덮어쓰기 가능)
G1_MIN_SCHEMA_RATE = 0.98
G3_MAX_COST_USD = settings.bakeoff_cost_cap_usd
GROUND_TRUTH_A_BETTER = True  # fixtures/README: A > B

Q1_MIN_STD = 15.0
Q2_TARGET_LOW, Q2_TARGET_HIGH = 0.15, 0.25
Q3_MAX_BLEED_RATE = 0.10
Q5_STD_LOW, Q5_STD_HIGH = 3.0, 12.0
Q6_MIN_DIVERSITY = 0.70

MARKETER_HINTS = re.compile(
    r"CTR|CVR|ROAS|타깃팅|캠페인|전환율|퍼널|브랜딩\s*전략|마케팅\s*관점",
    re.IGNORECASE,
)

_REACTION_KEYS = set(Reaction.model_fields.keys())


@dataclass
class ParsedLine:
    reaction: Reaction
    ad_id: str
    run: int
    cost_usd: float
    line_no: int


@dataclass
class ScoreReport:
    participant: str
    total_lines: int
    valid_lines: int
    parse_errors: list[str] = field(default_factory=list)
    total_cost_usd: float = 0.0
    gates: dict[str, bool] = field(default_factory=dict)
    metrics: dict[str, float] = field(default_factory=dict)
    quality: dict[str, float] = field(default_factory=dict)
    quality_total: float = 0.0


def _load_jsonl(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for i, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        line = raw.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError as e:
            raise ValueError(f"line {i}: invalid JSON: {e}") from e
    return rows


def _parse_line(obj: dict[str, Any], line_no: int) -> ParsedLine:
    ad_id = obj.get("ad_id")
    if not ad_id:
        raise ValueError("missing ad_id (AD_A or AD_B)")
    run = int(obj.get("run", 0))
    cost = float(obj.get("cost_usd", 0.0))
    payload = {k: v for k, v in obj.items() if k in _REACTION_KEYS}
    reaction = Reaction.model_validate(payload)
    return ParsedLine(reaction=reaction, ad_id=str(ad_id), run=run, cost_usd=cost, line_no=line_no)


def _score_q2(neg_rate: float) -> float:
    if Q2_TARGET_LOW <= neg_rate <= Q2_TARGET_HIGH:
        return 20.0
    if neg_rate < Q2_TARGET_LOW:
        dist = Q2_TARGET_LOW - neg_rate
    else:
        dist = neg_rate - Q2_TARGET_HIGH
    return max(0.0, 20.0 * (1.0 - dist / 0.25))


def _score_q5(std_val: float) -> float:
    if Q5_STD_LOW <= std_val <= Q5_STD_HIGH:
        return 10.0
    if std_val < Q5_STD_LOW:
        dist = Q5_STD_LOW - std_val
        span = Q5_STD_LOW
    else:
        dist = std_val - Q5_STD_HIGH
        span = Q5_STD_HIGH
    return max(0.0, 10.0 * (1.0 - dist / span))


def score_file(path: Path, *, cost_cap: float) -> ScoreReport:
    stem = path.stem
    participant = stem.removeprefix("results_") if stem.startswith("results_") else stem
    report = ScoreReport(participant=participant, total_lines=0, valid_lines=0)

    try:
        raw_rows = _load_jsonl(path)
    except ValueError as e:
        report.parse_errors.append(str(e))
        report.gates = {"G1": False, "G2": False, "G3": True}
        return report

    report.total_lines = len(raw_rows)
    parsed: list[ParsedLine] = []

    for i, obj in enumerate(raw_rows, start=1):
        try:
            parsed.append(_parse_line(obj, i))
            report.valid_lines += 1
        except Exception as e:  # noqa: BLE001 — bake-off: 한 줄 실패 기록
            report.parse_errors.append(f"line {i}: {e}")

    schema_rate = report.valid_lines / report.total_lines if report.total_lines else 0.0
    report.gates["G1"] = schema_rate >= G1_MIN_SCHEMA_RATE
    report.gates["G2"] = len(report.parse_errors) == 0 and report.total_lines > 0
    report.total_cost_usd = sum(p.cost_usd for p in parsed)
    report.gates["G3"] = report.total_cost_usd <= cost_cap
    report.metrics["schema_rate"] = schema_rate
    report.metrics["total_cost_usd"] = report.total_cost_usd

    if not parsed:
        report.quality_total = 0.0
        return report

    clicks = [p.reaction.click_intention for p in parsed]
    neg_rate = sum(1 for c in clicks if c < 40) / len(clicks)
    bleed_rate = sum(
        1 for p in parsed if MARKETER_HINTS.search(p.reaction.first_impression_text)
    ) / len(parsed)

    by_ad: dict[str, list[int]] = defaultdict(list)
    for p in parsed:
        by_ad[p.ad_id].append(p.reaction.click_intention)

    std_all = pstdev(clicks) if len(clicks) > 1 else 0.0
    q4_ok = False
    if "AD_A" in by_ad and "AD_B" in by_ad:
        q4_ok = mean(by_ad["AD_A"]) > mean(by_ad["AD_B"])
        if not GROUND_TRUTH_A_BETTER:
            q4_ok = mean(by_ad["AD_A"]) < mean(by_ad["AD_B"])

    run_groups: dict[tuple[str, str], list[int]] = defaultdict(list)
    for p in parsed:
        run_groups[(p.reaction.persona_id, p.ad_id)].append(p.reaction.click_intention)
    run_stds = [
        pstdev(vals) for vals in run_groups.values() if len(vals) > 1
    ]
    q5_std = mean(run_stds) if run_stds else 0.0

    texts = [p.reaction.first_impression_text for p in parsed]
    q6_div = len(set(texts)) / len(texts)

    report.metrics.update(
        {
            "click_std": std_all,
            "negative_rate": neg_rate,
            "bleed_rate": bleed_rate,
            "q4_direction_ok": float(q4_ok),
            "q5_mean_run_std": q5_std,
            "text_diversity": q6_div,
        }
    )

    q1 = 25.0 if std_all > Q1_MIN_STD else max(0.0, 25.0 * (std_all / Q1_MIN_STD))
    q2 = _score_q2(neg_rate)
    q3 = 15.0 if bleed_rate < Q3_MAX_BLEED_RATE else max(
        0.0, 15.0 * (1.0 - (bleed_rate - Q3_MAX_BLEED_RATE) / 0.2)
    )
    q4 = 15.0 if q4_ok else 0.0
    q5 = _score_q5(q5_std)
    q6 = 10.0 if q6_div > Q6_MIN_DIVERSITY else max(0.0, 10.0 * (q6_div / Q6_MIN_DIVERSITY))
    q7 = 5.0  # 단일 파일 제출 시 만점; 다수 파일 비교 시 상대 순위로 재계산

    report.quality = {"Q1": q1, "Q2": q2, "Q3": q3, "Q4": q4, "Q5": q5, "Q6": q6, "Q7": q7}
    gates_ok = all(report.gates.values())
    report.quality_total = sum(report.quality.values()) if gates_ok else 0.0

    return report


def _print_report(r: ScoreReport) -> None:
    print(f"\n=== bake-off: {r.participant} ===")
    print(f"lines: {r.valid_lines}/{r.total_lines} valid  cost: ${r.total_cost_usd:.4f}")
    if r.parse_errors:
        print("parse_errors:")
        for e in r.parse_errors[:10]:
            print(f"  - {e}")
        if len(r.parse_errors) > 10:
            print(f"  ... +{len(r.parse_errors) - 10} more")
    print("Gates:", " ".join(f"{k}={'PASS' if v else 'FAIL'}" for k, v in r.gates.items()))
    for k, v in r.metrics.items():
        print(f"  {k}: {v:.4f}" if isinstance(v, float) else f"  {k}: {v}")
    if r.quality:
        print("Quality:", " ".join(f"{k}={v:.1f}" for k, v in r.quality.items()))
        print(f"TOTAL (Gate 통과 시): {r.quality_total:.1f}/100")


def smoke(path: Path) -> int:
    data = json.loads(path.read_text(encoding="utf-8"))
    obj = {**data, "ad_id": "AD_A", "run": 0}
    _parse_line(obj, 1)
    print(f"smoke OK: {path.name} validates as bake-off line + Reaction")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="bake-off jsonl scorer")
    parser.add_argument("files", nargs="*", help="results_*.jsonl paths")
    parser.add_argument("--smoke", metavar="JSON", help="single reaction JSON smoke test")
    parser.add_argument("--cost-cap", type=float, default=G3_MAX_COST_USD)
    args = parser.parse_args()

    if args.smoke:
        return smoke(Path(args.smoke))

    if not args.files:
        parser.print_help()
        return 1

    reports = [score_file(Path(f), cost_cap=args.cost_cap) for f in args.files]
    for r in reports:
        _print_report(r)

    if len(reports) > 1:
        passed = [r for r in reports if all(r.gates.values())]
        if passed:
            winner = max(passed, key=lambda x: x.quality_total)
            print(f"\n>>> 채택 후보(품질 최고): {winner.participant} ({winner.quality_total:.1f})")
        else:
            print("\n>>> Gate 통과 참가자 없음")

    return 0 if all(all(r.gates.values()) for r in reports) else 1


if __name__ == "__main__":
    sys.exit(main())
