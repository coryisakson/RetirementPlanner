"""Capital gain netting and the Qualified Dividends and Capital Gain Tax Worksheet (line 16)."""

from __future__ import annotations

from decimal import Decimal

from planner_engine.rules.models import Bracket, FilingStatus, TaxRules
from planner_engine.tax.common import ZERO, Frozen, need, positive
from planner_engine.tax.ordinary import regular_tax


class CapitalGains(Frozen):
    net: Decimal  # Schedule D line 16: short-term + long-term
    included: Decimal  # Form 1040 line 7a: the net gain, or the loss up to the limit
    loss_limit: Decimal
    net_capital_gain: Decimal  # QDCG line 3: smaller of Sch. D lines 15 and 16, 0 if either <= 0


def net_capital_gains(
    short_term: Decimal, long_term: Decimal, status: FilingStatus, rules: TaxRules
) -> CapitalGains:
    """Schedule D netting. A net loss is allowed up to the IRC 1211(b) limit (no carryover here)."""
    limits = need(
        rules.federal.capital_loss_limit,
        "federal.capital_loss_limit",
        rules.tax_year,
        "federal_income_tax",
    )
    limit = limits.get(status)
    net = short_term + long_term
    included = net if net >= 0 else max(net, -limit)
    ncg = min(long_term, net) if long_term > 0 and net > 0 else ZERO
    return CapitalGains(net=net, included=included, loss_limit=limit, net_capital_gain=ncg)


class PreferentialTax(Frozen):
    """QDCG worksheet lines 1-25 (exact amounts, cents kept)."""

    lines: dict[str, Decimal]
    ordinary_amount: Decimal  # line 5
    preferential_tax: Decimal  # lines 18 + 21 (0% part is line 9)
    tax: Decimal  # line 25

    @property
    def used_worksheet(self) -> bool:
        """True when the worksheet result (line 23) is the tax, i.e. not beaten by line 24."""
        return self.lines["23"] <= self.lines["24"]


def ltcg_brackets(rules: TaxRules, status: FilingStatus) -> list[Bracket]:
    table = need(
        rules.federal.ltcg_qd_brackets,
        "federal.ltcg_qd_brackets",
        rules.tax_year,
        "federal_income_tax",
    )
    brackets = table.get(status)
    if [b.rate for b in brackets] != sorted(b.rate for b in brackets) or len(brackets) != 3:
        raise ValueError("the QDCG worksheet needs three ascending LTCG/QD rates (0/15/20)")
    return brackets


def qdcg_worksheet(
    *,
    taxable_income: Decimal,
    qualified_dividends: Decimal,
    net_capital_gain: Decimal,
    status: FilingStatus,
    rules: TaxRules,
) -> PreferentialTax:
    """Qualified Dividends and Capital Gain Tax Worksheet, 2025 Form 1040 instructions, line 16.

    `taxable_income` is line 1 (Form 1040 line 15, or FEITW line 3 with Form 2555). Lines 6 and 13
    are the starts of the 15% and 20% LTCG/QD brackets. Lines 22 and 24 use the Tax Table below the
    cut-off and the Tax Computation Worksheet above it. Amounts keep cents; the caller rounds
    line 25 when it reaches Form 1040 line 16.
    """
    zero_rate, mid, top = ltcg_brackets(rules, status)
    ln: dict[str, Decimal] = {"1": taxable_income, "2": qualified_dividends, "3": net_capital_gain}
    ln["4"] = ln["2"] + ln["3"]
    ln["5"] = positive(ln["1"] - ln["4"])
    ln["6"] = mid.over
    ln["7"] = min(ln["1"], ln["6"])
    ln["8"] = min(ln["5"], ln["7"])
    ln["9"] = ln["7"] - ln["8"]  # taxed at the 0% rate
    ln["10"] = min(ln["1"], ln["4"])
    ln["11"] = ln["9"]
    ln["12"] = ln["10"] - ln["11"]
    ln["13"] = top.over
    ln["14"] = min(ln["1"], ln["13"])
    ln["15"] = ln["5"] + ln["9"]
    ln["16"] = positive(ln["14"] - ln["15"])
    ln["17"] = min(ln["12"], ln["16"])
    ln["18"] = ln["17"] * mid.rate
    ln["19"] = ln["9"] + ln["17"]
    ln["20"] = ln["10"] - ln["19"]
    ln["21"] = ln["20"] * top.rate
    ln["22"] = regular_tax(ln["5"], status, rules)
    ln["23"] = ln["18"] + ln["21"] + ln["22"] + ln["9"] * zero_rate.rate
    ln["24"] = regular_tax(ln["1"], status, rules)
    ln["25"] = min(ln["23"], ln["24"])
    return PreferentialTax(
        lines=ln,
        ordinary_amount=ln["5"],
        preferential_tax=ln["18"] + ln["21"] if ln["23"] <= ln["24"] else ZERO,
        tax=ln["25"],
    )


class CollectiblesTax(Frozen):
    """The 28% rate gain layer (Schedule D line 18, Schedule D Tax Worksheet line 43).

    `tax` is the tax on the collectibles gain alone: the smaller of `max_rate` x the gain and the
    ordinary-rate tax on that slice stacked on top of the household's ordinary income. Whole
    amounts keep cents; the caller rounds line 16."""

    gain: Decimal  # the 28% rate gain inside taxable income
    max_rate: Decimal
    ordinary_base: Decimal  # ordinary income the slice is stacked on
    tax_at_cap: Decimal
    tax_at_ordinary: Decimal
    tax: Decimal
    method: str  # "capped" (28% was lower) or "ordinary"

    @property
    def rate_applied(self) -> Decimal:
        return (self.tax / self.gain).quantize(Decimal("0.0001")) if self.gain else ZERO


def collectibles_tax(
    *,
    gain: Decimal,
    ordinary_base: Decimal,
    status: FilingStatus,
    rules: TaxRules,
) -> CollectiblesTax:
    """Tax on `gain` of collectibles gain on top of `ordinary_base` of ordinary taxable income.

    IRC 1(h)(1)(F) caps the rate at 28% and the tax never exceeds the tax with the gain taxed as
    ordinary income, so the smaller of 28% of the gain and the ordinary-rate tax on the slice
    (the tax table / formula on base + gain less on base)."""
    rate = need(
        rules.federal.collectibles_max_rate,
        "federal.collectibles_max_rate",
        rules.tax_year,
        "collectibles",
    )
    at_cap = gain * rate
    at_ordinary = regular_tax(ordinary_base + gain, status, rules) - regular_tax(
        ordinary_base, status, rules
    )
    capped = at_cap < at_ordinary
    return CollectiblesTax(
        gain=gain,
        max_rate=rate,
        ordinary_base=ordinary_base,
        tax_at_cap=at_cap,
        tax_at_ordinary=at_ordinary,
        tax=at_cap if capped else at_ordinary,
        method="capped" if capped else "ordinary",
    )
