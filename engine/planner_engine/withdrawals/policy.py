"""Spending strategies: how much the household spends each year.

The strategy decides HOW MUCH; the tax engine (the one-year step) still decides from which
accounts, and grosses the withdrawals up for the tax they cause.

Each year of the strategy (from its start year) it sees the portfolio P (every account's
balance at the prior December 31), the price index, last year's portfolio return and the year's
guaranteed income G (Social Security and pensions). Portfolio rules compute a draw D from the
portfolio, and the spending need is D + G: the rate is the after-tax spending the portfolio
funds; income tax on the withdrawals comes on top. Essentials vs discretionary sets the spending
directly (income covers essentials first, the portfolio the rest).

- fixed_real (4% rule): D0 = rate x P (or the initial amount) in the first year, then D0 x the
  inflation since the start.
- constant_percent: D = rate x P.
- floor_ceiling: D = rate x P, at least the floor and at most the ceiling (indexed).
- guardrails (Guyton-Klinger): last year's D plus inflation (none after a losing year when the
  current rate is above the initial rate); a current rate D / P above the initial rate by more
  than the upper guardrail cuts D (not in the final years), below by more than the lower
  guardrail raises D.
- vpw: D = P x the annuity-due payment per $1 over the years to the final age at the mix's
  expected real return: r / ((1 + r)(1 - (1 + r)^-n)), n = final age - age + 1.
- rmd: D = P / the IRS divisor for the youngest living person's age (Uniform Lifetime Table, or
  the Single Life Table below its first age).
- buckets: a fixed real budget (as fixed_real) held as a cash bucket (cash_years x D), a bond
  bucket (bond_years x D) and a growth (stock) bucket. Spending comes from cash; cash and then
  bonds are refilled from growth after a year stocks rose (or every year), else cash is refilled
  from bonds. The buckets set every account's asset mix that year (an approximation: the
  household holds one mix, rescaled to the actual portfolio each year).
- essentials: spending = essentials + discretionary (indexed); discretionary is cut when the
  real portfolio is below the threshold share of its real value at the start.

Budget rules (fixed_real, buckets, essentials) are scaled by the survivor share after a death;
portfolio-percentage rules are not. Each year's rule and numbers go into the year's trace.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from decimal import Decimal

from planner_engine.accounts.money import ZERO, cents
from planner_engine.markets.returns import AssetClass
from planner_engine.rules.models import TaxRules
from planner_engine.rules.requirements import Feature
from planner_engine.tax.common import TraceEntry, need, show
from planner_engine.withdrawals.models import SpendingStrategy

ONE = Decimal(1)
RATE_Q = Decimal("0.000001")


@dataclass(frozen=True)
class SpendYear:
    year: int
    portfolio: Decimal  # start of year (prior Dec 31), nominal
    index: Decimal  # price index vs the plan's start year
    inflation_last_year: Decimal  # inflation during the prior year (raises this year's prices)
    prior_return: Decimal | None  # last year's portfolio return (None: first year)
    prior_stock_return: Decimal | None  # last year's stock return on the path
    returns: Mapping[AssetClass, Decimal]  # this year's asset-class returns (buckets)
    guaranteed: Decimal  # Social Security + pensions this year
    youngest_age: int
    stock_share: Decimal  # the portfolio's stock share at the start of the year
    years_left: int  # this year to the horizon end, inclusive
    survivor_share: Decimal  # 1, or the survivor spending share after a death
    rules: TaxRules


@dataclass(frozen=True)
class SpendDecision:
    spending: Decimal  # the spending need from the strategy (before one-offs, housing, ...)
    draw: Decimal  # portfolio-funded part (spending - guaranteed income, for portfolio rules)
    rule: str  # which rule fired
    trace: TraceEntry
    mix: Mapping[AssetClass, Decimal] | None = None  # buckets: every account's mix this year


@dataclass
class SpendingPolicy:
    strategy: SpendingStrategy
    start_year: int
    start_index: Decimal = ONE
    start_portfolio: Decimal = ZERO
    first_draw: Decimal = ZERO
    last_draw: Decimal | None = None
    buckets: dict[str, Decimal] = field(default_factory=dict)

    def _first(self, y: SpendYear) -> Decimal:
        s = self.strategy
        if s.initial_amount is not None:
            return cents(s.initial_amount * y.index)
        return cents(s.rate * y.portfolio)

    def decide(self, y: SpendYear) -> SpendDecision:
        s = self.strategy
        first = y.year == self.start_year
        if first:
            self.start_index = y.index
            self.start_portfolio = y.portfolio
            self.first_draw = self._first(y)
        since = y.index / self.start_index  # inflation since the strategy started
        lines: dict[str, Decimal] = {
            "portfolio": y.portfolio,
            "guaranteed_income": y.guaranteed,
            "inflation_since_start": since.quantize(RATE_Q),
        }
        rules: dict[str, str] = {}
        mix: Mapping[AssetClass, Decimal] | None = None
        budget = False
        k = s.kind
        if k == "fixed_real":
            draw = cents(self.first_draw * since)
            rule = "first year: rate x portfolio" if first else "last amount + inflation"
            budget = True
            lines["first_year_draw"] = self.first_draw
        elif k == "constant_percent":
            draw = cents(s.rate * y.portfolio)
            rule = "rate x portfolio"
            lines["rate"] = s.rate
        elif k == "floor_ceiling":
            raw = cents(s.rate * y.portfolio)
            draw, rule = raw, "rate x portfolio"
            lines["rate"] = s.rate
            lines["rate_x_portfolio"] = raw
            if s.floor is not None and raw < (lo := cents(s.floor * y.index)):
                draw, rule = lo, "floor (indexed)"
                lines["floor"] = lo
            if s.ceiling is not None and raw > (hi := cents(s.ceiling * y.index)):
                draw, rule = hi, "ceiling (indexed)"
                lines["ceiling"] = hi
        elif k == "guardrails":
            draw, rule = self._guardrails(y, first, lines)
        elif k == "vpw":
            draw, rule = self._vpw(y, lines)
        elif k == "rmd":
            draw, rule = self._rmd(y, lines, rules)
        elif k == "buckets":
            draw = cents(self.first_draw * since)
            budget = True
            rule, mix = self._buckets(y, draw, first, lines)
        else:  # essentials
            ess = cents(s.essentials * y.index)
            disc = cents(s.discretionary * y.index)
            real_now = y.portfolio / y.index
            real_start = self.start_portfolio / self.start_index
            low = real_start > 0 and real_now < s.threshold * real_start
            lines.update(
                essentials=ess,
                discretionary_planned=disc,
                real_portfolio=cents(real_now),
                threshold_real=cents(s.threshold * real_start),
            )
            if low:
                disc = cents(disc * (ONE - s.discretionary_cut))
                rule = "portfolio below threshold: discretionary cut"
            else:
                rule = "essentials + discretionary"
            spending = ess + disc
            if y.survivor_share != ONE:
                spending = cents(spending * y.survivor_share)
                lines["survivor_share"] = y.survivor_share
            lines.update(discretionary=disc, spending=spending)
            return SpendDecision(
                spending=spending,
                draw=max(spending - y.guaranteed, ZERO),
                rule=rule,
                trace=self._trace(rule, lines, rules),
            )
        draw = max(draw, ZERO)
        self.last_draw = draw
        if budget and y.survivor_share != ONE:
            draw = cents(draw * y.survivor_share)
            lines["survivor_share"] = y.survivor_share
        spending = draw + y.guaranteed
        lines.update(draw=draw, spending=spending)
        return SpendDecision(
            spending=spending, draw=draw, rule=rule, trace=self._trace(rule, lines, rules), mix=mix
        )

    def _trace(self, rule: str, lines: dict[str, Decimal], rules: dict[str, str]) -> TraceEntry:
        return TraceEntry(
            step="spending_strategy",
            description=f"Spending strategy: {self.strategy.describe()}. Rule this year: {rule}",
            rules=rules,
            lines=lines,
        )

    def _guardrails(
        self, y: SpendYear, first: bool, lines: dict[str, Decimal]
    ) -> tuple[Decimal, str]:
        s = self.strategy
        initial_rate = (
            self.first_draw / self.start_portfolio if self.start_portfolio > 0 else s.rate
        ).quantize(RATE_Q)
        lines["initial_rate"] = initial_rate
        if first or self.last_draw is None:
            return self.first_draw, "first year: initial rate x portfolio"
        prev = self.last_draw
        rate_before = prev / y.portfolio if y.portfolio > 0 else Decimal("Infinity")
        skip = (
            s.skip_inflation_after_loss
            and y.prior_return is not None
            and y.prior_return < 0
            and rate_before > initial_rate
        )
        draw = prev if skip else cents(prev * (ONE + y.inflation_last_year))
        rules_fired = ["no inflation raise after a losing year" if skip else "last + inflation"]
        current = draw / y.portfolio if y.portfolio > 0 else Decimal("Infinity")
        upper = initial_rate * (ONE + s.upper_guardrail)
        lower = initial_rate * (ONE - s.lower_guardrail)
        lines.update(
            last_draw=prev,
            current_rate=current.quantize(RATE_Q) if y.portfolio > 0 else ONE,
            upper_guardrail_rate=upper.quantize(RATE_Q),
            lower_guardrail_rate=lower.quantize(RATE_Q),
        )
        if current > upper and y.years_left > s.no_cut_final_years:
            draw = cents(draw * (ONE - s.cut))
            rules_fired.append(f"above the upper guardrail: cut {s.cut:.0%}")
        elif current > upper:
            rules_fired.append("above the upper guardrail, but in the final years: no cut")
        elif current < lower:
            draw = cents(draw * (ONE + s.raise_by))
            rules_fired.append(f"below the lower guardrail: raise {s.raise_by:.0%}")
        return draw, "; ".join(rules_fired)

    def _vpw(self, y: SpendYear, lines: dict[str, Decimal]) -> tuple[Decimal, str]:
        s = self.strategy
        share = s.stock_share if s.stock_share is not None else y.stock_share
        r = share * s.stock_return + (ONE - share) * s.bond_return
        n = max(s.final_age - y.youngest_age + 1, 1)
        rate = vpw_rate(r, n)
        lines.update(
            stock_share=share.quantize(RATE_Q),
            expected_real_return=r.quantize(RATE_Q),
            years_to_final_age=Decimal(n),
            vpw_rate=rate,
        )
        return cents(rate * y.portfolio), f"VPW rate at age {y.youngest_age}"

    def _rmd(
        self, y: SpendYear, lines: dict[str, Decimal], rules: dict[str, str]
    ) -> tuple[Decimal, str]:
        age = y.youngest_age
        uniform = need(
            y.rules.rmd.uniform_lifetime_table,
            "rmd.uniform_lifetime_table",
            y.rules.tax_year,
            Feature.RMD.value,
        )
        if age >= min(uniform):
            divisor = uniform[min(age, max(uniform))]
            path = f"rmd.uniform_lifetime_table[{min(age, max(uniform))}]"
        else:
            single = need(
                y.rules.distributions.sepp.single_life_table,
                "distributions.sepp.single_life_table",
                y.rules.tax_year,
                Feature.RMD.value,
            )
            divisor = single[min(age, max(single))]
            path = f"distributions.sepp.single_life_table[{min(age, max(single))}]"
        rules[path] = show(divisor)
        lines["divisor"] = divisor
        draw = cents(y.portfolio / divisor) if divisor > 1 else y.portfolio
        return draw, f"portfolio / divisor at age {age}"

    def _buckets(
        self, y: SpendYear, draw: Decimal, first: bool, lines: dict[str, Decimal]
    ) -> tuple[str, Mapping[AssetClass, Decimal]]:
        s = self.strategy
        p = max(y.portfolio, ZERO)
        cash_target = cents(draw * s.cash_years)
        bond_target = cents(draw * s.bond_years)
        if first or not self.buckets:
            cash = min(cash_target, p)
            bonds = min(bond_target, p - cash)
            b = {"cash": cash, "bonds": bonds, "growth": p - cash - bonds}
            rule = "first year: fill the cash and bond buckets"
        else:
            total = sum(self.buckets.values(), ZERO)
            scale = p / total if total > 0 else ZERO
            b = {k: cents(v * scale) for k, v in self.buckets.items()}
            b["growth"] = p - b["cash"] - b["bonds"]
            up = y.prior_stock_return is not None and y.prior_stock_return > 0
            if s.refill == "annual" or up:
                move = min(max(cash_target - b["cash"], ZERO), max(b["growth"], ZERO))
                b["cash"] += move
                b["growth"] -= move
                move_b = min(max(bond_target - b["bonds"], ZERO), max(b["growth"], ZERO))
                b["bonds"] += move_b
                b["growth"] -= move_b
                why = "every year" if s.refill == "annual" else "stocks rose last year"
                rule = f"refill cash and bonds from growth ({why})"
            else:
                move = min(max(cash_target - b["cash"], ZERO), max(b["bonds"], ZERO))
                b["cash"] += move
                b["bonds"] -= move
                rule = "stocks fell last year: refill cash from bonds only"
        lines.update(
            cash_bucket=b["cash"],
            bond_bucket=b["bonds"],
            growth_bucket=b["growth"],
            cash_target=cash_target,
            bond_target=bond_target,
        )
        mix: dict[AssetClass, Decimal]
        if p > 0:
            c, bo = (b["cash"] / p).quantize(RATE_Q), (b["bonds"] / p).quantize(RATE_Q)
            mix = {"cash": c, "bonds": bo, "stocks": ONE - c - bo}
        else:
            mix = {"cash": ONE}
        # The year: spending leaves the cash bucket, then each bucket earns its class return.
        spent_cash = min(draw, b["cash"])
        rest = draw - spent_cash
        b["cash"] -= spent_cash
        from_bonds = min(rest, b["bonds"])
        b["bonds"] -= from_bonds
        b["growth"] -= rest - from_bonds
        r = y.returns
        self.buckets = {
            "cash": cents(b["cash"] * (ONE + r["cash"])),
            "bonds": cents(b["bonds"] * (ONE + r["bonds"])),
            "growth": cents(max(b["growth"], ZERO) * (ONE + r["stocks"])),
        }
        return rule, mix


def vpw_rate(real_return: Decimal, years: int) -> Decimal:
    """Annuity-due payment per $1 over `years` at `real_return` (the whole balance when 1 year
    is left)."""
    if years <= 1:
        return ONE
    r = real_return
    if r == 0:
        return (ONE / years).quantize(RATE_Q)
    return (r / ((ONE + r) * (ONE - (ONE + r) ** -years))).quantize(RATE_Q)
