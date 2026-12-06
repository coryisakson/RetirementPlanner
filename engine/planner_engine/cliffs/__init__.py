"""ACA premium tax credit, Medicaid FPL test, IRMAA (2-year lookback), each on its own MAGI."""

from planner_engine.cliffs.aca import (
    AcaInput,
    AcaMember,
    AcaResult,
    applicable_figure,
    premium_tax_credit,
)
from planner_engine.cliffs.common import Headroom, headroom, poverty_line
from planner_engine.cliffs.csr import csr_headroom
from planner_engine.cliffs.irmaa import (
    IrmaaInput,
    IrmaaPersonInput,
    IrmaaResult,
    irmaa_headroom,
    irmaa_surcharges,
    last_magi_in_tier,
    tier_for,
    tier_table,
)
from planner_engine.cliffs.magi import (
    Magi,
    MagiInputs,
    aca_magi,
    irmaa_magi,
    magi_inputs,
    medicaid_magi,
)
from planner_engine.cliffs.medicaid import (
    MedicaidInput,
    MedicaidPerson,
    MedicaidResult,
    medicaid_eligibility,
)
from planner_engine.cliffs.year import CliffYear, HealthYear, PersonHealthYear, evaluate_cliffs

__all__ = [
    "AcaInput",
    "AcaMember",
    "AcaResult",
    "CliffYear",
    "Headroom",
    "HealthYear",
    "IrmaaInput",
    "IrmaaPersonInput",
    "IrmaaResult",
    "Magi",
    "MagiInputs",
    "MedicaidInput",
    "MedicaidPerson",
    "MedicaidResult",
    "PersonHealthYear",
    "aca_magi",
    "applicable_figure",
    "csr_headroom",
    "evaluate_cliffs",
    "headroom",
    "irmaa_headroom",
    "irmaa_magi",
    "irmaa_surcharges",
    "last_magi_in_tier",
    "magi_inputs",
    "medicaid_eligibility",
    "medicaid_magi",
    "poverty_line",
    "premium_tax_credit",
    "tier_for",
    "tier_table",
]
