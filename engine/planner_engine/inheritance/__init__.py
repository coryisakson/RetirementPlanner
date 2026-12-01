"""Inheritance (step 11): after-tax value to heirs at each death, by heir and tax layer."""

from planner_engine.inheritance.analyze import (
    METHOD,
    EstateContext,
    beneficiaries,
    death_event,
    scale_account,
    summarize,
)
from planner_engine.inheritance.estate_tax import federal_estate_tax, tentative_tax
from planner_engine.inheritance.models import (
    SPOUSE,
    BeneficiaryShare,
    DeathEvent,
    Designation,
    EstatePlan,
    Heir,
    InheritanceResult,
)

__all__ = [
    "METHOD",
    "SPOUSE",
    "BeneficiaryShare",
    "DeathEvent",
    "Designation",
    "EstateContext",
    "EstatePlan",
    "Heir",
    "InheritanceResult",
    "beneficiaries",
    "death_event",
    "federal_estate_tax",
    "scale_account",
    "summarize",
    "tentative_tax",
]
