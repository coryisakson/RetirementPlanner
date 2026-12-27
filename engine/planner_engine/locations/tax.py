"""Local income tax, asset taxes and health cost for one year at one location (pure).

Order: income by type (US dollars from the year's tax return and withdrawals) -> local currency
at the year's FX rate -> special regime (flat rate on covered income) -> progressive base and
tariff -> flat groups (e.g. Abgeltungsteuer) -> surcharges -> simplified foreign tax credit
against US income tax -> asset taxes -> health cost -> back to US dollars.

Every value read from the profile goes through `need`: a null leaf raises `RulesBlockedError`
naming `location:<id>.<path>`, so it blocks only a run that reaches it. Every step adds a trace
entry for the "show the math" UI.

Simplifications (flagged in the trace): no local deductions or credits beyond the allowances in
the profile (no Italian detrazioni, no German Vorsorgeaufwendungen); a couple's base is split
evenly when the profile taxes individuals; the foreign tax credit is one pro-rata limit with no
baskets or carryovers (Form 1116 is not modelled).
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import ROUND_FLOOR, Decimal

from pydantic import Field

from planner_engine.accounts.growth import GrowthRecord
from planner_engine.accounts.money import ZERO, cents
from planner_engine.accounts.withdrawals import TaxTreatment, WithdrawalRecord
from planner_engine.locations.models import (
    INCOME_TYPES,
    IncomeType,
    LocalTax,
    LocationProfile,
    PerHousehold,
    Schedule,
    TaxTable,
)
from planner_engine.rules.models import Leaf
from planner_engine.rules.requirements import BlockedValue, RulesBlockedError
from planner_engine.tax.common import Frozen, TraceEntry, show
from planner_engine.tax.federal import TaxResult
from planner_engine.tax.inputs import TaxInput

ONE = Decimal(1)
UNIT = Decimal(1)


def need[T](leaf: Leaf[T] | None, profile: LocationProfile, path: str, year: int, why: str) -> T:
    """A profile value, or a run-blocking error naming it when it is null (or missing)."""
    if leaf is None or leaf.value is None:
        todo = (
            leaf.todo
            if leaf is not None and leaf.todo
            else "TODO(verify): no value in the location profile"
        )
        raise RulesBlockedError(year, [BlockedValue(f"location:{profile.id}.{path}", todo, why)])
    return leaf.value


def _floor(x: Decimal) -> Decimal:
    return x.quantize(UNIT, rounding=ROUND_FLOOR)


def _index(inflation: Decimal, years: int) -> Decimal:
    return (ONE + inflation) ** years


# --- income by type ------------------------------------------------------------------------------


class IncomeByType(Frozen):
    """The year's income by local income type, US dollars.

    `gross` is what a local tax looks at; `us_taxable` the part in US gross income (used when a
    US state starts from federal taxable income and exempts a type)."""

    gross: dict[IncomeType, Decimal]
    us_taxable: dict[IncomeType, Decimal]
    # Wages excluded from US income on Form 2555 (line 45 of both spouses): no foreign tax credit
    # for the local tax on them (IRC 911(d)(6)).
    excluded_wages: Decimal = ZERO


def income_by_type(
    tax_input: TaxInput,
    tax: TaxResult,
    records: Sequence[WithdrawalRecord],
    growth: Sequence[GrowthRecord],
    *,
    pensions: Decimal,
    social_security: Decimal,
) -> IncomeByType:
    """Classify the year's income. QCDs go to charity and are left out; cash and HSA draws and
    the tax-free basis of a brokerage sale are not income."""
    gross: dict[IncomeType, Decimal] = dict.fromkeys(INCOME_TYPES, ZERO)
    taxable: dict[IncomeType, Decimal] = dict.fromkeys(INCOME_TYPES, ZERO)
    for r in records:
        if r.qcd:
            continue
        for p in r.pieces:
            if r.purpose == "conversion":
                if p.treatment is TaxTreatment.ORDINARY:
                    gross["roth_conversions"] += p.amount
                    taxable["roth_conversions"] += p.taxable
                continue
            if p.treatment in (TaxTreatment.CAPITAL_GAIN, TaxTreatment.COLLECTIBLE_GAIN):
                gross["capital_gains"] += p.amount
                taxable["capital_gains"] += p.taxable
            elif p.treatment is TaxTreatment.ORDINARY:
                gross["pretax_distributions"] += p.amount
                taxable["pretax_distributions"] += p.taxable
            elif r.account_kind == "roth_ira" or p.source.startswith("roth"):
                gross["roth_distributions"] += p.amount
                taxable["roth_distributions"] += p.taxable
    harvested = max(
        tax_input.long_term_capital_gain + tax_input.collectible_gain - taxable["capital_gains"],
        ZERO,
    )
    gross["capital_gains"] += harvested  # 0% harvest: realized gain without a withdrawal
    taxable["capital_gains"] += harvested
    interest = sum((g.interest + g.dividends for g in growth), ZERO)
    # Net rental income (a loss counts as zero) and rental depreciation recapture: the profiles
    # have no rental income type, so they are taxed locally like interest and dividends.
    interest += max(tax_input.rental_income, ZERO) + tax_input.unrecaptured_section_1250_gain
    gross["interest_dividends"] = interest
    taxable["interest_dividends"] = interest
    excluded = min(tax.foreign_exclusion, tax_input.wages)  # the projection has no SE income
    gross["wages"] = tax_input.wages
    taxable["wages"] = tax_input.wages - excluded
    gross["pensions"] = taxable["pensions"] = pensions
    gross["social_security"] = social_security
    taxable["social_security"] = tax.taxable_social_security
    return IncomeByType(gross=gross, us_taxable=taxable, excluded_wages=excluded)


# --- tariff --------------------------------------------------------------------------------------


def _scaled(schedule: Schedule, factor: Decimal) -> Schedule:
    if factor == ONE:
        return schedule
    if schedule.kind == "brackets":
        return schedule.model_copy(
            update={
                "brackets": tuple(
                    b.model_copy(update={"over": cents(b.over * factor)}) for b in schedule.brackets
                )
            }
        )
    return schedule.model_copy(
        update={
            "zones": tuple(
                z.model_copy(
                    update={"start": cents(z.start * factor), "base": cents(z.base * factor)}
                )
                for z in schedule.zones
            )
        }
    )


def schedule_tax(schedule: Schedule, x: Decimal) -> Decimal:
    """Tax on base `x` under one schedule (cents kept)."""
    if x <= 0:
        return ZERO
    if schedule.kind == "brackets":
        out = ZERO
        bs = schedule.brackets
        for i, b in enumerate(bs):
            top = bs[i + 1].over if i + 1 < len(bs) else None
            if x <= b.over:
                break
            part = (min(x, top) if top is not None else x) - b.over
            out += part * b.rate
        return out
    zone = next(z for z in reversed(schedule.zones) if z.start <= x)
    t = (x - zone.base) / zone.divisor
    return max((zone.a * t + zone.b) * t + zone.c, ZERO)


def table_for(local: LocalTax, year: int) -> tuple[int, TaxTable]:
    """The latest table not after `year` (else the first), with its index."""
    pick = 0
    for i, t in enumerate(local.tables):
        if t.tax_year <= year:
            pick = i
    return pick, local.tables[pick]


def tariff(
    table: TaxTable,
    base: Decimal,
    joint: bool,
    factor: Decimal,
    profile: LocationProfile,
    path: str,
    year: int,
) -> tuple[Decimal, dict[str, Decimal]]:
    """Progressive tax on `base` (local currency) with the table's joint rule and rounding."""
    single = _scaled(
        need(table.schedule, profile, f"{path}.schedule", year, "local income tax"), factor
    )
    x = _floor(base) if table.round_down else base
    lines: dict[str, Decimal] = {"base": x}
    if not joint:
        tax = schedule_tax(single, x)
    elif table.joint == "joint_schedule":
        js = _scaled(
            need(table.joint_schedule, profile, f"{path}.joint_schedule", year, "local income tax"),
            factor,
        )
        tax = schedule_tax(js, x)
    else:
        half = _floor(x / 2) if table.round_down else x / 2
        lines["half_base"] = half
        one = schedule_tax(single, half)
        if table.round_down:
            one = _floor(one)
        tax = 2 * one
    if table.round_down:
        tax = _floor(tax)
    lines["tax"] = tax
    return tax, lines


# --- one year ------------------------------------------------------------------------------------


class PersonFacts(Frozen):
    owner: str
    age: int
    social_security: Decimal = ZERO
    social_security_start: int | None = None  # first year with benefits


class LocalYearInput(Frozen):
    year: int
    profile: LocationProfile
    joint: bool
    people: tuple[PersonFacts, ...]
    usd_per_unit: Decimal  # FX: US dollars per unit of the profile's currency
    inflation: Decimal
    start_year: int  # scenario start: start-year amounts are indexed from here
    regime_active: bool = False
    regime_year: int | None = None  # 1 = first regime year
    regime_note: str = ""
    account_value: Decimal = ZERO  # December 31 of the prior year, all accounts (USD)
    home_value: Decimal = ZERO  # USD, this year
    home_here: bool = False  # the home is at this location
    home_assessed_ratio: Decimal = Decimal(1)  # assessed / market value of the home


class LocalYearResult(Frozen):
    profile_id: str
    profile_name: str
    currency: str
    usd_per_unit: Decimal
    us_resident: bool
    regime: str | None  # name of the special regime applied this year
    table_year: int | None
    table_status: str  # verified / projected / none
    income_local: dict[str, Decimal]  # by income type, local currency
    base_local: Decimal  # progressive base
    schedule_tax_local: Decimal
    flat_tax_local: dict[str, Decimal]
    regime_tax_local: Decimal
    surcharges_local: dict[str, Decimal]
    income_tax_local: Decimal
    income_tax: Decimal  # USD
    foreign_tax_credit: Decimal  # USD, against US income tax
    asset_taxes: dict[str, Decimal]  # USD
    asset_tax: Decimal  # USD
    health_cost_local: Decimal
    health_cost: Decimal  # USD
    # Cash the year costs beyond US federal tax: local tax + asset taxes + health - credit.
    net_cost: Decimal
    trace: list[TraceEntry]
    # Costs that could not be computed from the inputs (e.g. a blank Grundsteuermessbetrag):
    # left out of net_cost and flagged, never silently counted as zero.
    unknown: list[str] = Field(default_factory=list)


class PropertyTaxResult(Frozen):
    property_id: str
    tax: Decimal  # USD
    trace: TraceEntry
    unknown: str | None = None
    note: TraceEntry | None = None  # extra trace line (e.g. a possible duplicate of the home)


def property_tax_year(
    profile: LocationProfile,
    property_id: str,
    label: str,
    value: Decimal,
    year: int,
    rented: bool = False,
    assessed_ratio: Decimal = Decimal(1),
) -> PropertyTaxResult:
    """Yearly property tax on one owned property, at the property's OWN location profile.

    tax = `asset_taxes.home_property_rate` x assessed value, where assessed value = market value x
    `assessed_ratio` (USD: a rate times a US-dollar value needs no
    currency conversion, as for the asset taxes in `local_year`). No homeowner exemption (the
    property is not the primary residence) and not waived by a special regime (a US-state tax,
    not a foreign asset tax). A rented property is not taxed here (rental income is not
    modelled) and says so in its trace. A profile without a rate leaves the tax unknown, never
    zero.
    """
    step = f"property_tax:{property_id}"
    at = profile.asset_taxes
    if rented:
        return PropertyTaxResult(
            property_id=property_id,
            tax=ZERO,
            trace=TraceEntry(
                step=step,
                description=f"{label}: rented, so no property tax is charged here (rental income "
                "and its taxes are not modelled)",
            ),
        )
    if at.home_property_rate is None:
        msg = (
            f"{step}: {label} is in {profile.id}, which has no asset_taxes.home_property_rate; "
            "its property tax is UNKNOWN and not counted (not treated as zero tax)"
        )
        return PropertyTaxResult(
            property_id=property_id,
            tax=ZERO,
            trace=TraceEntry(step=step, description=msg),
            unknown=msg,
        )
    r = need(at.home_property_rate, profile, "asset_taxes.home_property_rate", year, "property tax")
    assessed = cents(value * assessed_ratio)
    tax = cents(assessed * r)
    lines = {"value": value, "property_tax": tax}
    if assessed_ratio != 1:
        lines = {
            "value": value,
            "assessed_ratio": assessed_ratio,
            "assessed_value": assessed,
            "property_tax": tax,
        }
    return PropertyTaxResult(
        property_id=property_id,
        tax=tax,
        trace=TraceEntry(
            step=step,
            description=f"{label}: property tax = {profile.id} rate x indexed value, USD, no "
            "homeowner exemption (not the primary residence), not waived by a special regime",
            rules={f"location:{profile.id}.asset_taxes.home_property_rate": show(r)},
            lines=lines,
        ),
    )


def home_tax_away(
    profile: LocationProfile,
    value: Decimal,
    assessed_ratio: Decimal,
    year: int,
    usd_per_unit: Decimal,
) -> PropertyTaxResult:
    """The home's property tax in a year the household lives elsewhere, at the home's OWN
    location profile: the owner still pays it. The home is not the primary residence then, so
    no homeowner exemption (Idaho: primary residence only). A Grundsteuer (Messbetrag x
    Hebesatz) does not depend on residence and is charged as at home. A profile with neither
    leaves the tax unknown, never zero. `property_id` is "home"."""
    step = "home_property_away"
    at = profile.asset_taxes
    where = profile.name or profile.id
    if at.home_property_rate is not None:
        r = need(at.home_property_rate, profile, "asset_taxes.home_property_rate", year, "")
        assessed = cents(value * assessed_ratio)
        tax = cents(assessed * r)
        return PropertyTaxResult(
            property_id="home",
            tax=tax,
            trace=TraceEntry(
                step=step,
                description=f"Home in {where} while living elsewhere: property tax = rate x "
                "assessed value, USD, no homeowner exemption (not the primary residence)",
                rules={f"location:{profile.id}.asset_taxes.home_property_rate": show(r)},
                lines={
                    "home_value": value,
                    "assessed_ratio": assessed_ratio,
                    "assessed_value": assessed,
                    "property_tax": tax,
                },
            ),
        )
    if at.home_multiplier is not None and at.home_base_amount is not None:
        hebesatz = need(at.home_multiplier, profile, "asset_taxes.home_multiplier", year, "")
        local_amt = cents(at.home_base_amount * hebesatz)
        tax = cents(local_amt * usd_per_unit)
        return PropertyTaxResult(
            property_id="home",
            tax=tax,
            trace=TraceEntry(
                step=step,
                description=f"Home in {where} while living elsewhere: property tax "
                "(Grundsteuer) = Messbetrag x Hebesatz, local currency, then at the year's FX rate",
                rules={f"location:{profile.id}.asset_taxes.home_multiplier": show(hebesatz)},
                lines={
                    "messbetrag": at.home_base_amount,
                    "property_tax_local": local_amt,
                    "usd_per_unit": usd_per_unit,
                    "property_tax": tax,
                },
            ),
        )
    blank = (
        "the Grundsteuermessbetrag (asset_taxes.home_base_amount) is blank"
        if at.home_multiplier is not None
        else "it has no asset_taxes.home_property_rate"
    )
    msg = (
        f"home_property: the home is in {profile.id}, and {blank}; its property tax while you "
        "live elsewhere is UNKNOWN and not counted (not treated as zero tax)"
    )
    return PropertyTaxResult(
        property_id="home", tax=ZERO, trace=TraceEntry(step=step, description=msg), unknown=msg
    )


class DomicileTaxResult(Frozen):
    profile_id: str
    tax: Decimal  # USD
    trace: TraceEntry
    unknown: str | None = None


def domicile_tax_year(
    profile: LocationProfile,
    inp: LocalYearInput,
    income: IncomeByType,
    us_income_tax: Decimal,
    us_total_income: Decimal,
    federal_taxable_income: Decimal,
) -> DomicileTaxResult:
    """Income tax a US state charges its domiciliaries while the household lives elsewhere.

    Runs `local_year` for the DOMICILE profile (`inp.profile`, a US profile: USD, no regime, no
    assets, no home) and keeps only its `income_tax`: not its asset taxes, health costs or
    regime. No foreign tax credit: a state like Idaho credits only income tax paid to another
    STATE (Idaho Code 63-3029; Rule 700 excludes city and county taxes), never a foreign one. A
    profile without a tax table leaves the tax unknown, never zero.
    """
    step = f"domicile_income_tax:{profile.id}"
    if profile.local_tax is None:
        msg = (
            f"{step}: {profile.id} has no local_tax table; the domicile income tax is UNKNOWN "
            "and not counted (not treated as zero tax)"
        )
        return DomicileTaxResult(
            profile_id=profile.id,
            tax=ZERO,
            trace=TraceEntry(step=step, description=msg),
            unknown=msg,
        )
    r = local_year(inp, income, us_income_tax, us_total_income, federal_taxable_income)
    base = next((t for t in r.trace if t.step == "local_base"), None)
    lines: dict[str, Decimal] = {
        "federal_taxable_income": federal_taxable_income,
        "exempt_subtracted": base.lines.get("exempt_subtracted", ZERO) if base else ZERO,
        "base": r.base_local,
        "joint": ONE if inp.joint else ZERO,
        "income_tax": r.income_tax,
    }
    return DomicileTaxResult(
        profile_id=profile.id,
        tax=r.income_tax,
        trace=TraceEntry(
            step=step,
            description=f"{profile.name or profile.id} taxes its domiciliaries on worldwide "
            "income while the household lives elsewhere. No credit for foreign (e.g. German) "
            "tax: Idaho Code 63-3029 credits only income tax paid to another state",
            rules={f"location:{profile.id}.local_tax.table_year": str(r.table_year)},
            lines=lines,
        ),
    )


def _allowance(v: PerHousehold, joint: bool) -> Decimal:
    return v.joint if joint else v.single


def local_year(
    inp: LocalYearInput,
    income: IncomeByType,
    us_income_tax: Decimal,
    us_total_income: Decimal,
    federal_taxable_income: Decimal,
) -> LocalYearResult:
    """Local tax and costs for the year (see the module docstring)."""
    p = inp.profile
    year = inp.year
    fx = inp.usd_per_unit
    trace: list[TraceEntry] = []
    years_in = year - inp.start_year
    lt = p.local_tax

    income_local = {t: cents(v / fx) for t, v in income.gross.items()}
    base = ZERO
    schedule_tax_l = ZERO
    flat: dict[str, Decimal] = {}
    regime_tax = ZERO
    surcharges: dict[str, Decimal] = {}
    table_year: int | None = None
    status = "none"
    creditable_share = ZERO
    no_credit_l = ZERO  # excluded wages (local currency) whose local tax is not creditable

    if lt is not None:
        idx, table = table_for(lt, year)
        table_year = table.tax_year
        status = "verified" if table.tax_year == year else "projected"
        factor = (
            _index(inp.inflation, year - table.tax_year)
            if table.indexed and year > table.tax_year
            else ONE
        )
        path = f"local_tax.tables[{idx}]"
        covered: set[str] = set()
        regime = p.special_regime
        if inp.regime_active and regime is not None:
            rate = need(regime.rate, p, "special_regime.rate", year, regime.name)
            covered = set(regime.covers)
            regime_income = sum((income_local[t] for t in regime.covers), ZERO)
            regime_tax = cents(max(regime_income, ZERO) * rate)
            trace.append(
                TraceEntry(
                    step="local_regime",
                    description=f"{regime.name} (year {inp.regime_year}): flat rate on the "
                    "covered foreign-source income in place of the normal tax",
                    rules={f"location:{p.id}.special_regime.rate": show(rate)},
                    lines={"covered_income": regime_income, "regime_tax": regime_tax},
                )
            )
        by_group: dict[str, Decimal] = {}
        shares: dict[str, Decimal] = {}
        if lt.base == "federal_taxable_income":
            exempt = sum(
                (
                    income.us_taxable[t] / fx
                    for t, rule in lt.income.items()
                    if rule.method == "exempt"
                ),
                ZERO,
            )
            base = max(cents(federal_taxable_income / fx - exempt), ZERO)
            trace.append(
                TraceEntry(
                    step="local_base",
                    description="Local base: US taxable income (Form 1040 line 15) less the "
                    "federally taxed part of exempt income types",
                    lines={
                        "federal_taxable_income": federal_taxable_income,
                        "exempt_subtracted": cents(exempt),
                        "base": base,
                    },
                )
            )
        else:
            for t, rule in lt.income.items():
                if t in covered or rule.method == "exempt":
                    continue
                amount = income_local[t]
                share = ONE
                if rule.share_by_start_year is not None:
                    rows = need(
                        rule.share_by_start_year,
                        p,
                        f"local_tax.income.{t}.share_by_start_year",
                        year,
                        "local tax on " + t,
                    )
                    amount = ZERO
                    for person in inp.people:
                        if not person.social_security:
                            continue
                        start = person.social_security_start or year
                        row = next((r for r in reversed(rows) if r.from_year <= start), rows[0])
                        amount += cents(person.social_security / fx * row.share)
                        shares[f"{t}_{person.owner}"] = row.share
                elif rule.taxable_share is not None:
                    share = need(
                        rule.taxable_share, p, f"local_tax.income.{t}.taxable_share", year, t
                    )
                    amount = cents(amount * share)
                    shares[t] = share
                if rule.method == "schedule":
                    base += amount
                else:
                    assert rule.flat_group is not None
                    by_group[rule.flat_group] = by_group.get(rule.flat_group, ZERO) + amount
            base = max(base, ZERO)
            trace.append(
                TraceEntry(
                    step="local_base",
                    description="Local progressive base: income types taxed on the tariff, "
                    "times their taxable share (no local deductions modelled)",
                    rules={
                        f"location:{p.id}.local_tax.income.{k}.share": show(v)
                        for k, v in shares.items()
                    },
                    lines={**{f"income_{t}": income_local[t] for t in INCOME_TYPES}, "base": base},
                )
            )
        if base > 0:  # no progressive income: the tariff (and its values) is not needed
            schedule_tax_l, lines = tariff(table, base, inp.joint, factor, p, path, year)
            trace.append(
                TraceEntry(
                    step="local_tariff",
                    description=f"Local tariff ({table.tax_year} table"
                    + (", projected" if status == "projected" else "")
                    + (f", indexed x{factor:.4f}" if factor != ONE else "")
                    + f"; couples: {table.joint if inp.joint else 'single'})",
                    rules={f"location:{p.id}.{path}.schedule": f"source {table.schedule.source}"},
                    lines=lines,
                )
            )
        for g, amount in by_group.items():
            grp = lt.flat_groups[g]
            rate = need(grp.rate, p, f"local_tax.flat_groups.{g}.rate", year, grp.label)
            allow = (
                _allowance(
                    need(grp.allowance, p, f"local_tax.flat_groups.{g}.allowance", year, grp.label),
                    inp.joint,
                )
                if grp.allowance is not None
                else ZERO
            )
            taxed = max(amount - allow, ZERO)
            flat[g] = cents(taxed * rate)
            trace.append(
                TraceEntry(
                    step=f"local_flat_{g}",
                    description=f"{grp.label}: (income - allowance) x rate",
                    rules={f"location:{p.id}.local_tax.flat_groups.{g}.rate": show(rate)},
                    lines={"income": amount, "allowance": allow, "tax": flat[g]},
                )
            )
        targets = {"schedule": schedule_tax_l, **flat}
        for s in lt.surcharges:
            on = base if s.kind == "on_base" else targets.get(s.applies_to, ZERO)
            if on <= 0:
                continue  # nothing to surcharge: its values are not needed
            rate = need(s.rate, p, f"local_tax.surcharges.{s.key}.rate", year, s.label)
            if s.kind == "on_base":
                amt = cents(base * rate)
            else:
                t_tax = targets.get(s.applies_to, ZERO)
                ex = (
                    _allowance(
                        need(
                            s.exemption, p, f"local_tax.surcharges.{s.key}.exemption", year, s.label
                        ),
                        inp.joint,
                    )
                    if s.exemption is not None
                    else ZERO
                )
                if t_tax <= ex:
                    amt = ZERO
                else:
                    amt = t_tax * rate
                    if s.phase_in_rate is not None:
                        cap = need(
                            s.phase_in_rate,
                            p,
                            f"local_tax.surcharges.{s.key}.phase_in_rate",
                            year,
                            s.label,
                        )
                        amt = min(amt, (t_tax - ex) * cap)
                    amt = cents(amt)
            surcharges[s.key] = amt
            trace.append(
                TraceEntry(
                    step=f"local_surcharge_{s.key}",
                    description=s.label,
                    rules={f"location:{p.id}.local_tax.surcharges.{s.key}.rate": show(rate)},
                    lines={"surcharge": amt},
                )
            )
        # Creditable share: local income tax on income types the US also taxes and the treaty
        # lets the US credit, pro rata to the local income they make up.
        taxed_types = [
            t
            for t, rule in lt.income.items()
            if (t in covered or rule.method != "exempt") and income_local[t] > 0
        ]
        total_l = sum((income_local[t] for t in taxed_types), ZERO)
        cred_l = sum(
            (
                income_local[t]
                for t in taxed_types
                if lt.income[t].credit == "full" and lt.income[t].us_taxes
            ),
            ZERO,
        )
        wages_rule = lt.income.get("wages")
        if (
            income.excluded_wages > 0
            and "wages" in taxed_types
            and wages_rule is not None
            and wages_rule.credit == "full"
            and wages_rule.us_taxes
        ):
            no_credit_l = min(cents(income.excluded_wages / fx), income_local["wages"])
            cred_l -= no_credit_l
        creditable_share = cred_l / total_l if total_l > 0 else ZERO

    income_tax_l = (
        schedule_tax_l + sum(flat.values(), ZERO) + regime_tax + sum(surcharges.values(), ZERO)
    )
    income_tax = cents(income_tax_l * fx)

    credit = ZERO
    if lt is not None and lt.foreign_tax_credit and income_tax > 0:
        creditable_tax = cents(income_tax * creditable_share)
        cred_us_income = sum(
            (
                income.us_taxable[t]
                for t, rule in lt.income.items()
                if rule.credit == "full" and rule.us_taxes
            ),
            ZERO,
        )
        limit = (
            cents(us_income_tax * min(cred_us_income / us_total_income, ONE))
            if us_total_income > 0
            else ZERO
        )
        credit = max(min(creditable_tax, limit), ZERO)
        trace.append(
            TraceEntry(
                step="foreign_tax_credit",
                description="Foreign tax credit (SIMPLIFIED, not Form 1116): the smaller of the "
                "local tax on creditable income and US income tax x creditable income / total "
                "income. Treaty re-sourcing is assumed for income the US taxes by citizenship; "
                "no baskets, no carryover, NIIT not offset"
                + (
                    ". No credit for the local tax on wages excluded on Form 2555 (IRC "
                    "911(d)(6)): those wages are taken out of the creditable share pro rata"
                    if no_credit_l
                    else ""
                ),
                lines={
                    "local_income_tax_usd": income_tax,
                    **({"excluded_wages_local": no_credit_l} if no_credit_l else {}),
                    "creditable_local_tax": creditable_tax,
                    "us_income_tax": us_income_tax,
                    "creditable_us_income": cred_us_income,
                    "us_total_income": us_total_income,
                    "limit": limit,
                    "credit": credit,
                },
            )
        )

    # Asset taxes (rates x US-dollar values: no currency conversion needed; a Messbetrag is in
    # local currency and converted).
    at = p.asset_taxes
    unknown: list[str] = []
    regime_exempt = bool(
        inp.regime_active and p.special_regime is not None and p.special_regime.exempts_asset_taxes
    )
    assets: dict[str, Decimal] = {}
    if at.financial_assets_rate is not None and inp.account_value > 0 and not regime_exempt:
        r = need(
            at.financial_assets_rate, p, "asset_taxes.financial_assets_rate", year, "asset tax"
        )
        assets["financial_assets"] = cents(inp.account_value * r)
    if (
        inp.home_value > 0
        and not inp.home_here
        and not regime_exempt
        and at.foreign_property_rate is not None
    ):
        r = need(at.foreign_property_rate, p, "asset_taxes.foreign_property_rate", year, "IVIE")
        assets["foreign_property"] = cents(cents(inp.home_value * inp.home_assessed_ratio) * r)
    if inp.home_value > 0 and inp.home_here and at.home_property_rate is not None:
        r = need(at.home_property_rate, p, "asset_taxes.home_property_rate", year, "property tax")
        # The exemption is defined on the assessed value: the ratio comes first.
        assessed_home = cents(inp.home_value * inp.home_assessed_ratio)
        exempt = ZERO
        if at.home_exemption_share is not None:
            share = need(at.home_exemption_share, p, "asset_taxes.home_exemption_share", year, "")
            exempt = assessed_home * share
            if at.home_exemption_cap is not None:
                exempt = min(
                    exempt,
                    need(at.home_exemption_cap, p, "asset_taxes.home_exemption_cap", year, ""),
                )
        assets["home_property"] = cents(max(assessed_home - exempt, ZERO) * r)
    if inp.home_value > 0 and inp.home_here and at.home_multiplier is not None:
        hebesatz = need(at.home_multiplier, p, "asset_taxes.home_multiplier", year, "property tax")
        if at.home_base_amount is None:
            unknown.append(
                "home_property: property tax UNKNOWN - enter the Grundsteuermessbetrag "
                "(asset_taxes.home_base_amount); not counted (not treated as zero tax)"
            )
            trace.append(
                TraceEntry(
                    step="home_property_unknown",
                    description="Property tax = Messbetrag x Hebesatz, but the Messbetrag is "
                    "blank: the property tax is unknown and left out of this year's costs",
                    rules={f"location:{p.id}.asset_taxes.home_multiplier": show(hebesatz)},
                )
            )
        else:
            local_amt = cents(at.home_base_amount * hebesatz)
            assets["home_property"] = cents(local_amt * fx)
            trace.append(
                TraceEntry(
                    step="home_property",
                    description="Property tax (Grundsteuer) = Messbetrag x Hebesatz, local "
                    "currency, then at the year's FX rate",
                    rules={f"location:{p.id}.asset_taxes.home_multiplier": show(hebesatz)},
                    lines={
                        "messbetrag": at.home_base_amount,
                        "property_tax_local": local_amt,
                        "property_tax": assets["home_property"],
                    },
                )
            )
    if assets or regime_exempt:
        trace.append(
            TraceEntry(
                step="asset_taxes",
                description="Asset taxes: rate x prior Dec 31 account value (financial assets), "
                "rate x home value (property)"
                + ("; waived under the special regime" if regime_exempt else ""),
                lines={
                    "account_value": inp.account_value,
                    "home_value": inp.home_value,
                    **(
                        {
                            "home_assessed_ratio": inp.home_assessed_ratio,
                            "home_assessed_value": cents(inp.home_value * inp.home_assessed_ratio),
                        }
                        if inp.home_assessed_ratio != 1
                        else {}
                    ),
                    **{k: v for k, v in assets.items()},
                },
            )
        )
    asset_tax = sum(assets.values(), ZERO)

    # Health cost.
    h = p.health
    health_l = ZERO
    index = _index(inp.inflation, years_in)
    n = max(len(inp.people), 1)
    if h.kind == "percent_of_income":
        rate = sum(
            (
                need(c.rate, p, f"health.components[{i}].rate", year, "health contribution")
                for i, c in enumerate(h.components)
            ),
            ZERO,
        )
        income_cap: Decimal | None = (
            need(h.income_cap, p, "health.income_cap", year, "health") if h.income_cap else None
        )
        minimum = (
            need(h.minimum_annual, p, "health.minimum_annual", year, "health") * index
            if h.minimum_annual
            else ZERO
        )
        each = sum((income_local[t] for t in h.income_types), ZERO) / n
        counted = min(each, income_cap) if income_cap is not None else each
        # Each person's rate: a childless household pays a component's childless rate from
        # its age threshold on (only then are those values needed).
        rates: dict[str, Decimal] = {}
        for person in inp.people or (PersonFacts(owner="person", age=0),):
            r_p = rate
            for i, c in enumerate(h.components):
                if not h.childless or c.childless_rate is None:
                    continue
                path = f"health.components[{i}]"
                from_age = need(
                    c.childless_from_age, p, f"{path}.childless_from_age", year, c.label
                )
                if person.age >= from_age:
                    r_p += need(
                        c.childless_rate, p, f"{path}.childless_rate", year, c.label
                    ) - need(c.rate, p, f"{path}.rate", year, c.label)
            rates[person.owner] = r_p
        per_person = [max(counted * r, minimum) for r in rates.values()]
        health_l = cents(sum(per_person, ZERO))  # one entry per person (n of them)
        per = sum(per_person, ZERO) / n
        trace.append(
            TraceEntry(
                step="local_health",
                description="Health contribution: rate x each person's share of the counted "
                "income (capped), at least the minimum; per person"
                + (
                    "; childless household: childless rates from the age threshold"
                    if h.childless
                    else ""
                ),
                lines={
                    "rate": rate,
                    **{f"rate_{o}": r for o, r in rates.items() if r != rate},
                    "income_each": cents(each),
                    "counted": cents(counted),
                    "per_person": cents(per),
                    "health_cost": health_l,
                },
            )
        )
    elif h.kind == "fixed_annual":
        per = need(h.minimum_annual, p, "health.minimum_annual", year, "health") * index
        health_l = cents(per * n)
        trace.append(
            TraceEntry(
                step="local_health",
                description="Health: fixed yearly contribution per person (start-year amount, "
                "indexed)",
                lines={"per_person": cents(per), "health_cost": health_l},
            )
        )
    elif h.kind == "premium_by_age":
        for person in inp.people:
            prem = next((r for r in reversed(h.premiums) if r.from_age <= person.age), None)
            if prem is not None:
                health_l += cents(prem.annual * index)
        trace.append(
            TraceEntry(
                step="local_health",
                description="Health: private premium by age per person (start-year, indexed)",
                lines={"health_cost": health_l},
            )
        )
    health = cents(health_l * fx)

    return LocalYearResult(
        profile_id=p.id,
        profile_name=p.name or p.id,
        currency=p.currency,
        usd_per_unit=fx,
        us_resident=p.us_resident,
        regime=p.special_regime.name if inp.regime_active and p.special_regime else None,
        table_year=table_year,
        table_status=status,
        income_local={k: v for k, v in income_local.items()},
        base_local=base,
        schedule_tax_local=schedule_tax_l,
        flat_tax_local=flat,
        regime_tax_local=regime_tax,
        surcharges_local=surcharges,
        income_tax_local=cents(income_tax_l),
        income_tax=income_tax,
        foreign_tax_credit=credit,
        asset_taxes=assets,
        asset_tax=asset_tax,
        health_cost_local=health_l,
        health_cost=health,
        net_cost=income_tax + asset_tax + health - credit,
        trace=trace,
        unknown=unknown,
    )


def none_result(profile: LocationProfile | None) -> LocalYearResult:
    """A year with no local tax or costs (no profile, or a step 8 profile)."""
    return LocalYearResult(
        profile_id=profile.id if profile else "",
        profile_name=(profile.name or profile.id) if profile else "",
        currency=profile.currency if profile else "USD",
        usd_per_unit=ONE,
        us_resident=profile.us_resident if profile else True,
        regime=None,
        table_year=None,
        table_status="none",
        income_local={},
        base_local=ZERO,
        schedule_tax_local=ZERO,
        flat_tax_local={},
        regime_tax_local=ZERO,
        surcharges_local={},
        income_tax_local=ZERO,
        income_tax=ZERO,
        foreign_tax_credit=ZERO,
        asset_taxes={},
        asset_tax=ZERO,
        health_cost_local=ZERO,
        health_cost=ZERO,
        net_cost=ZERO,
        trace=[],
    )


__all__ = [
    "IncomeByType",
    "LocalYearInput",
    "LocalYearResult",
    "PersonFacts",
    "income_by_type",
    "local_year",
    "need",
    "none_result",
    "schedule_tax",
    "table_for",
    "tariff",
]
