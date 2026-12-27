"""A realistic default scenario so the UI is usable before persistence (step 7).

Married couple filing jointly. Alex (born 1968) still works and retires mid-2030 at 62; Sam
(born 1970) is not working. Alex has a 401(k) at the current employer (20% Roth deferrals), an
old 401(k) left at a previous employer in 2019 (pre-tax and Roth money, no new contributions), and
the couple has a brokerage account, Sam's Roth IRA and cash. Their heirs are two adult children.
Amounts are illustrative, not anyone's.

They live in McCall, Idaho (seed location profile below). Both are on Alex's employer plan through
2030, then on an ACA marketplace plan until Medicare at 65 (Alex from March 2033, Sam from
September 2035). The benchmark (SLCSP) premiums are illustrative placeholders: look up the real
ones for the household's ages and county on HealthCare.gov and enter them per year.
"""

from __future__ import annotations

import os
from functools import cache
from pathlib import Path
from typing import Any

from planner_engine.locations import load_location_dir

SEED_DIR = Path(__file__).resolve().parents[2] / "rules" / "locations"


@cache
def _seed_dicts(directory: Path) -> tuple[dict[str, Any], ...]:
    return tuple(p.model_dump(mode="json") for p in load_location_dir(directory))


def seed_locations() -> list[dict[str, Any]]:
    """Copies of the seeded profiles (rules/locations), for a new plan to use and edit."""
    rules = os.environ.get("RULES_DIR")
    directory = Path(rules) / "locations" if rules else SEED_DIR
    return [dict(d) for d in _seed_dicts(directory)] if directory.is_dir() else []


# Seed location profile. The Medicaid setting is data with its source, editable in the UI.
MCCALL_IDAHO: dict[str, Any] = {
    "id": "us-id-mccall",
    "name": "McCall, Idaho",
    "country": "US",
    "region": "ID",
    "us_resident": True,
    "fpl_area": "contiguous_48_and_dc",
    "medicaid_expansion": {
        "value": True,
        "source": "https://healthandwelfare.idaho.gov/services-programs/medicaid-health/medicaid-expansion",
        "verified": "2026-11-30",
        "note": "Idaho DHW: expansion approved in 2018, implemented January 2020, adults 19-64 "
        "up to 138% FPL. Work requirements (P.L. 119-21) reviewed from 2027; not modelled.",
    },
}


def sample_scenario(start_year: int = 2026) -> dict[str, Any]:
    return {
        "name": "Sample: MFJ, one still working",
        "start_year": start_year,
        "end_year": None,
        "filing_status": "mfj",
        "taxpayer": {
            "name": "Alex",
            "birth_date": "1968-03-15",
            "retirement_date": "2030-07-01",
            "wages": "150000.00",
            "wage_growth": None,
            "life_expectancy": 92,
            "social_security": {
                "pia_monthly": "3200.00",
                "claim_age_years": 67,
                "claim_age_months": 0,
            },
        },
        "spouse": {
            "name": "Sam",
            "birth_date": "1970-09-10",
            "wages": "0.00",
            "life_expectancy": 95,
            "social_security": {
                "pia_monthly": "1400.00",
                "claim_age_years": 64,
                "claim_age_months": 0,
            },
        },
        "accounts": [
            {
                "account": {
                    "kind": "employer_plan",
                    "id": "alex-401k",
                    "name": "Alex 401(k)",
                    "owner": "taxpayer",
                    "plan_type": "401k",
                    "employer": "Current employer",
                    "pre_tax": "620000.00",
                    "roth_contributions": "30000.00",
                    "roth_earnings": "12000.00",
                    "roth_first_contribution_year": 2018,
                    "roth_percentage": "0.20",
                },
                "asset_mix": {"stocks": "0.60", "bonds": "0.40"},
                "contributions": {"employee_deferral": "24000.00", "employer": "7500.00"},
                "current_employer": True,
            },
            {
                "account": {
                    "kind": "employer_plan",
                    "id": "alex-old-401k",
                    "name": "Alex old 401(k)",
                    "owner": "taxpayer",
                    "plan_type": "401k",
                    "employer": "Previous employer",
                    "pre_tax": "180000.00",
                    "roth_contributions": "15000.00",
                    "roth_earnings": "9000.00",
                    "roth_first_contribution_year": 2014,
                    "roth_percentage": "0.50",
                    "separation_year": 2019,
                },
                "asset_mix": {"stocks": "0.60", "bonds": "0.40"},
            },
            {
                "account": {
                    "kind": "roth_ira",
                    "id": "sam-roth",
                    "name": "Sam Roth IRA",
                    "owner": "spouse",
                    "contributions": "60000.00",
                    "earnings": "65000.00",
                    "first_contribution_year": 2012,
                },
                "asset_mix": {"stocks": "0.80", "bonds": "0.20"},
            },
            {
                "account": {
                    "kind": "taxable",
                    "id": "brokerage",
                    "name": "Joint brokerage",
                    "owner": "taxpayer",
                    "balance": "380000.00",
                    "cost_basis": "240000.00",
                    "dividend_yield": "0.015",
                },
                "asset_mix": {"stocks": "0.70", "bonds": "0.30"},
            },
            {
                "account": {
                    "kind": "cash",
                    "id": "cash",
                    "name": "Savings",
                    "owner": "taxpayer",
                    "balance": "40000.00",
                },
            },
        ],
        "spending": {"annual": "105000.00", "indexed": True, "one_off": []},
        "assumptions": {
            "inflation": "0.025",
            "returns": {
                "stocks": "0.06",
                "bonds": "0.035",
                "cash": "0.02",
                "real_estate": "0.04",
            },
            # ECB euro reference rate, 2026-11-27 (USD per EUR): an assumption, held fixed.
            "fx": {"EUR": "1.0957"},
        },
        "health": {
            "coverage": [
                {
                    "person": "taxpayer",
                    "kind": "employer",
                    "start_year": start_year,
                    "end_year": 2030,
                },
                {
                    "person": "spouse",
                    "kind": "employer",
                    "start_year": start_year,
                    "end_year": 2030,
                },
                {
                    "person": "taxpayer",
                    "kind": "aca",
                    "start_year": 2031,
                    "end_year": 2033,
                    "slcsp_annual": "11000.00",
                },
                {
                    "person": "spouse",
                    "kind": "aca",
                    "start_year": 2031,
                    "end_year": 2035,
                    "slcsp_annual": "10000.00",
                },
            ],
            "household_size": None,
            "prior_magi": {},
            "near_cliff_margin": "5000.00",
        },
        "location": MCCALL_IDAHO,
        "law": {"aca_subsidy_cliff": None},
        # Step 9b: the seeded profiles are copied in (editable, versioned with the plan). With no
        # timeline, `location` is one entry with no end from the start year, run with the plan's
        # own copy of that profile below (so Idaho income tax is charged). Add segments on the
        # Locations tab to move (e.g. McCall to 2035, then Sulmona).
        "locations": seed_locations(),
        "location_timeline": [],
        "mortgage": None,
        "home": None,
        # Baseline order: the sample's numbers are those of the plain projection. Pick another
        # strategy on the Projection page, or run the lever analysis.
        "strategy": {
            "withdrawal": {"kind": "baseline", "ceiling": "bracket_12", "fill_beyond_need": False},
            "roth_conversion": {"kind": "none"},
            "ltcg_harvest": False,
            "charitable_giving": "0.00",
            "use_qcd": False,
            "terminal_tax_rate": "0.00",
        },
        # Step 11: two adult children inherit equally (no death years: the estate is valued at
        # the end of the projection). Enter death years on the people to model survivor years.
        "estate": {
            "heirs": [
                {
                    "id": "jordan",
                    "name": "Jordan",
                    "relationship": "child",
                    "birth_date": "1998-05-01",
                    "income": "95000.00",
                    "filing_status": "single",
                },
                {
                    "id": "riley",
                    "name": "Riley",
                    "relationship": "child",
                    "birth_date": "2001-02-11",
                    "income": "60000.00",
                    "filing_status": "mfj",
                },
            ],
            "designations": [],
            "heir_policy": "tax_minimizing",
            "spouse_election": "treat_as_own",
        },
    }
