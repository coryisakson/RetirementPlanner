"""A realistic default scenario so the UI is usable before persistence (step 7).

Married couple filing jointly. Alex (born 1968) still works and retires mid-2030 at 62; Sam
(born 1970) is not working. Alex has a 401(k) at the current employer (20% Roth deferrals) and the
couple has a brokerage account, Sam's Roth IRA and cash. Amounts are illustrative, not anyone's.
"""

from __future__ import annotations

from typing import Any


def sample_scenario(start_year: int = 2026) -> dict[str, Any]:
    return {
        "name": "Sample: MFJ, one still working",
        "start_year": start_year,
        "end_year": None,
        "filing_status": "mfj",
        "taxpayer": {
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
        },
    }
