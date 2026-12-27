"""Fingerprints of the sample plan's projection, for regression fixtures.

`python tests/regression_fixture.py <out.json>` writes the fingerprints of the variants below
with the engine as it is checked out; a test compares a later engine against the file.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "engine"), str(ROOT / "api")]

from planner_api.projection import verified_rules  # noqa: E402
from planner_api.sample import MCCALL_IDAHO, sample_scenario  # noqa: E402
from planner_engine.projection import Scenario, project  # noqa: E402
from planner_engine.rules import TaxRules  # noqa: E402

SUMMARY_KEYS = [
    "years", "lifetime_federal_tax", "lifetime_additional_tax", "shortfall_years",
    "first_rmd_year", "social_security_start", "ending_balance", "ending_balance_real",
    "lifetime_aca_credit", "lifetime_aca_cliff_loss", "lifetime_irmaa_surcharge",
    "lifetime_cliff_costs", "near_cliff_years", "strategy", "lifetime_conversions",
    "lifetime_qcds", "ending_pretax_balance", "after_tax_ending_balance", "score",
    "lifetime_local_tax", "lifetime_us_and_local_tax", "net_to_heirs", "net_to_heirs_real",
    "tax_on_heirs",
]  # fmt: skip
ROW_KEYS = [
    "year", "deflator", "agi", "taxable_income", "federal_tax", "withdrawals_total",
    "conversions", "spending", "shortfall", "end_balances", "end_total", "local_tax",
    "rmd_required", "growth", "contributions", "surplus",
]  # fmt: skip


def fingerprint(data: dict[str, Any], rules: list[TaxRules] | tuple[TaxRules, ...]) -> Any:
    r = project(Scenario.model_validate(data), rules).model_dump(mode="json")
    return {
        "return_path": r["return_path"],
        "summary": {k: r["summary"][k] for k in SUMMARY_KEYS},
        "rows": [
            {
                **{k: row[k] for k in ROW_KEYS},
                "cliff_cost": row["cliffs"]["cliff_cost"],
                "social_security": row["income"]["social_security"],
                "wages": row["income"]["wages"],
            }
            for row in r["rows"]
        ],
    }


def untaxed_sample() -> dict[str, Any]:
    """The sample as the fixtures were recorded: years with no timeline entry paid no local tax.
    Since a location with no timeline is one open entry (run with the plan's copy of that
    profile), the seeded McCall copy would now charge Idaho tax; the stub copy (`location`, no
    tax tables) keeps those years untaxed, so the pinned numbers still check the rest of the
    engine. Other seeds (Stuttgart) are kept."""
    data = sample_scenario()
    data["locations"] = [
        MCCALL_IDAHO if p["id"] == MCCALL_IDAHO["id"] else p for p in data["locations"]
    ]
    return data


def variants() -> dict[str, dict[str, Any]]:
    conv = untaxed_sample()
    conv["strategy"]["roth_conversion"] = {"kind": "fill_to_bracket", "ceiling": "bracket_22"}
    stuttgart = untaxed_sample()
    stuttgart["location_timeline"] = [{"location_id": "de-stuttgart", "start_year": 2031}]
    deaths = untaxed_sample()
    deaths["taxpayer"]["death_year"] = 2050
    deaths["spouse"]["death_year"] = 2055
    return {
        "sample": untaxed_sample(),
        "sample_conversions_22": conv,
        "sample_stuttgart_2031": stuttgart,
        "sample_deaths_2050_2055": deaths,
    }


def fingerprints(rules: list[TaxRules] | tuple[TaxRules, ...]) -> dict[str, Any]:
    return {name: fingerprint(data, rules) for name, data in variants().items()}


if __name__ == "__main__":
    out = fingerprints(verified_rules(ROOT / "rules"))
    Path(sys.argv[1]).write_text(json.dumps(out, indent=1, sort_keys=True) + "\n")
