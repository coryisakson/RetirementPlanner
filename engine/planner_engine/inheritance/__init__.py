"""Inheritance (step 11): after-tax value to heirs at each death, by heir and tax layer."""

from planner_engine.inheritance.analyze import EstateContext, death_event, summarize
from planner_engine.inheritance.models import (
    BeneficiaryShare,
    DeathEvent,
    Designation,
    EstatePlan,
    Heir,
)

__all__ = [
    "BeneficiaryShare",
    "DeathEvent",
    "Designation",
    "EstateContext",
    "EstatePlan",
    "Heir",
    "death_event",
    "summarize",
]
