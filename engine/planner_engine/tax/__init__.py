"""Federal income tax, LTCG/QD stacking, NIIT, FEIE stacking, SS taxability, state (pluggable).

Pure functions over a `TaxInput` and a parsed `TaxRules` year; no I/O. Money is `Decimal` dollars.
"""

from planner_engine.tax.capital_gains import (
    CapitalGains,
    CollectiblesTax,
    PreferentialTax,
    collectibles_tax,
    net_capital_gains,
    qdcg_worksheet,
)
from planner_engine.tax.common import NearThreshold, TraceEntry, whole_dollars
from planner_engine.tax.deductions import (
    SeniorDeductionResult,
    StandardDeductionResult,
    senior_deduction,
    standard_deduction,
)
from planner_engine.tax.federal import DEFAULT_NEAR_MARGIN, TaxResult, compute_federal_tax
from planner_engine.tax.feie import (
    FeieStacking,
    Form2555Input,
    Form2555Result,
    QualifyingTest,
    feie_stacked_tax,
    form_2555,
    qualifying_days_in_year,
)
from planner_engine.tax.inputs import Person, TaxInput
from planner_engine.tax.niit import NiitResult, net_investment_income_tax
from planner_engine.tax.ordinary import bracket_rate, bracket_tax, regular_tax, tax_table_tax
from planner_engine.tax.social_security import SsTaxabilityResult, taxable_social_security

__all__ = [
    "DEFAULT_NEAR_MARGIN",
    "CapitalGains",
    "CollectiblesTax",
    "FeieStacking",
    "Form2555Input",
    "Form2555Result",
    "NearThreshold",
    "NiitResult",
    "Person",
    "PreferentialTax",
    "QualifyingTest",
    "SeniorDeductionResult",
    "SsTaxabilityResult",
    "StandardDeductionResult",
    "TaxInput",
    "TaxResult",
    "TraceEntry",
    "bracket_rate",
    "bracket_tax",
    "collectibles_tax",
    "compute_federal_tax",
    "feie_stacked_tax",
    "form_2555",
    "net_capital_gains",
    "net_investment_income_tax",
    "qdcg_worksheet",
    "qualifying_days_in_year",
    "regular_tax",
    "senior_deduction",
    "standard_deduction",
    "tax_table_tax",
    "taxable_social_security",
    "whole_dollars",
]
