"""Pydantic 모델(SSOT) → contracts/*.schema.json 생성 + 예시 검증.

실행 (저장소 루트에서):
    uv run python backend/scripts/export_contracts.py

- backend/app/schemas 의 모델에서 JSON Schema 를 생성해 contracts/ 에 쓴다.
- contracts/*.example.json 이 있으면 모델로 검증해 계약과 어긋나는지 확인한다.
"""

import json
import sys
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent.parent
_REPO_ROOT = _BACKEND_DIR.parent
_CONTRACTS_DIR = _REPO_ROOT / "contracts"

# `app` 패키지를 import 가능하게 (실행 위치 무관)
sys.path.insert(0, str(_BACKEND_DIR))

from app.schemas import AdAnalysis, Persona, Reaction, SimulationResult  # noqa: E402

_FIXTURES_DIR = _CONTRACTS_DIR / "fixtures"

# (모델, 산출 파일명, 예시 파일명)
_TARGETS = [
    (Persona, "persona.schema.json", "persona.example.json"),
    (AdAnalysis, "ad.schema.json", "ad.example.json"),
    (Reaction, "reaction.schema.json", "reaction.example.json"),
    (SimulationResult, "result.schema.json", "result.example.json"),
]


def _export_and_validate_examples() -> bool:
    failed = False
    for model, schema_name, example_name in _TARGETS:
        schema = model.model_json_schema()
        (_CONTRACTS_DIR / schema_name).write_text(
            json.dumps(schema, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"[OK] export {schema_name}")

        example_path = _CONTRACTS_DIR / example_name
        if example_path.exists():
            try:
                model.model_validate_json(example_path.read_text(encoding="utf-8"))
                print(f"[OK] validate {example_name} against {model.__name__}")
            except Exception as exc:  # noqa: BLE001
                failed = True
                print(f"[FAIL] {example_name} 가 계약과 어긋남: {exc}")
        else:
            print(f"[skip] {example_name} 없음 (예시 미작성)")
    return failed


def _validate_fixtures() -> bool:
    """공통 픽스처(bake-off·프론트 공유)를 계약으로 검증한다."""
    failed = False

    personas_path = _FIXTURES_DIR / "personas.json"
    if personas_path.exists():
        try:
            items = json.loads(personas_path.read_text(encoding="utf-8"))
            for item in items:
                Persona.model_validate(item)
            print(f"[OK] validate fixtures/personas.json ({len(items)} personas)")
        except Exception as exc:  # noqa: BLE001
            failed = True
            print(f"[FAIL] fixtures/personas.json 계약 위반: {exc}")

    ads_path = _FIXTURES_DIR / "ads.json"
    if ads_path.exists():
        try:
            ads = json.loads(ads_path.read_text(encoding="utf-8"))
            for ad in ads.values():
                AdAnalysis.model_validate(ad)
            print(f"[OK] validate fixtures/ads.json ({len(ads)} ads)")
        except Exception as exc:  # noqa: BLE001
            failed = True
            print(f"[FAIL] fixtures/ads.json 계약 위반: {exc}")

    return failed


def main() -> int:
    _CONTRACTS_DIR.mkdir(parents=True, exist_ok=True)
    failed = _export_and_validate_examples()
    failed = _validate_fixtures() or failed
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
