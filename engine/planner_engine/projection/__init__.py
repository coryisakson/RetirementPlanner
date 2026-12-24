"""Multi-year projection of one scenario on a return path (pure; no I/O)."""

from planner_engine.projection.models import (
    AccountPlan,
    Assumptions,
    ContributionPlan,
    ExtraContribution,
    IncomeLines,
    OneOffSpending,
    PensionPlan,
    PersonPlan,
    ProjectionResult,
    ProjectionSummary,
    PropertyPlan,
    Scenario,
    SocialSecurityPlan,
    SpendingPlan,
    WithdrawalLine,
    YearRow,
)
from planner_engine.projection.run import RuleBook, project, real
from planner_engine.projection.social_security import (
    BenefitYear,
    ClaimAdjustment,
    benefit_for_year,
    claim_adjustment,
)

__all__ = [
    "AccountPlan",
    "Assumptions",
    "BenefitYear",
    "ClaimAdjustment",
    "ContributionPlan",
    "ExtraContribution",
    "IncomeLines",
    "OneOffSpending",
    "PensionPlan",
    "PersonPlan",
    "ProjectionResult",
    "ProjectionSummary",
    "PropertyPlan",
    "RuleBook",
    "Scenario",
    "SocialSecurityPlan",
    "SpendingPlan",
    "WithdrawalLine",
    "YearRow",
    "benefit_for_year",
    "claim_adjustment",
    "project",
    "real",
]
