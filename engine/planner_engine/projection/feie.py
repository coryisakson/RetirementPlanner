"""The Form 2555 facts of one person-year from the location timeline's FEIE checkboxes (pure).

A timeline segment abroad carries a `FeieClaim` per person. In each year of that segment where
the person's box is checked, the projection gives the step a `Form2555Input` built here; the
step fills in the foreign wages (that person's W-2 wages after pre-tax plan deferrals, times the
share of the year inside the qualifying period, a judgment call: pay is taken to be earned
evenly over the year) and the federal tax core runs Form 2555 and the Foreign Earned Income Tax
Worksheet (`planner_engine.tax.feie`). Only wages count as foreign earned income: pensions,
401(k)/IRA withdrawals, Social Security, interest, dividends, gains and rent never do, and the
projection has no self-employment income input, so a retired person's exclusion is $0.

The annual limit is `federal.feie.max_exclusion` of the year's rules (verified, or projected by
the inflation assumption like every other indexed value; so are the housing limits).
"""

from __future__ import annotations

import calendar
from datetime import date
from decimal import Decimal

from planner_engine.accounts.models import OwnerId
from planner_engine.accounts.money import ZERO, cents
from planner_engine.locations.models import LocationProfile
from planner_engine.projection.models import FeieClaim, Scenario
from planner_engine.rules.models import TaxRules
from planner_engine.tax.common import Frozen, TraceEntry, show
from planner_engine.tax.feie.form2555 import Form2555Input, QualifyingTest, qualifying_days_in_year

# IRC 911(e)(2): after a revocation, no new election "before the 6th taxable year after the
# taxable year for which such revocation was made" without the Secretary's consent.
REELECTION_WAIT_YEARS = 5
REVOCATION_RULE = (
    "IRC 911(e): the election applies to this year and all later years until revoked; after a "
    "revocation it cannot be made again for 5 tax years without IRS consent"
)


class FeiePersonYear(Frozen):
    facts: Form2555Input  # foreign wages 0: the step fills them in
    wage_share: Decimal  # qualifying days / days in the year
    claim: FeieClaim
    period_start: date
    period_end: date
    notes: list[str]
    trace: TraceEntry


def claim_in_force(scenario: Scenario, owner: OwnerId, year: int) -> FeieClaim | None:
    """The person's checked FEIE claim in `year` (None: not claimed or not abroad)."""
    i = scenario.segment_index(year)
    if i is None:
        return None
    claim = scenario.location_timeline[i].feie.get(owner)
    return claim if claim is not None and claim.claim_feie else None


def _abroad(scenario: Scenario, year: int) -> bool:
    p = scenario.location_for(year) if scenario.segment_index(year) is not None else None
    return p is not None and not p.us_resident


def election_notes(scenario: Scenario, owner: OwnerId, year: int) -> list[str]:
    """IRC 911(e) flags for `year`: a revocation (abroad, unchecked after a checked year) and a
    new election within five tax years of one."""
    revoked: int | None = None
    claimed_before = False
    for y in range(scenario.start_year, year):
        if claim_in_force(scenario, owner, y) is not None:
            claimed_before = True
        elif claimed_before and _abroad(scenario, y):
            revoked, claimed_before = y, False
    notes: list[str] = []
    claimed = claim_in_force(scenario, owner, year) is not None
    if not claimed and claimed_before and _abroad(scenario, year):
        notes.append(
            f"{owner}: the box is unchecked after an earlier FEIE year: that revokes the "
            f"election from {year}; no new election before {year + REELECTION_WAIT_YEARS + 1} "
            "without IRS consent (IRC 911(e)(2))"
        )
    if claimed and revoked is not None and year <= revoked + REELECTION_WAIT_YEARS:
        notes.append(
            f"{owner}: FEIE claimed again within 5 tax years of revoking it in {revoked}: this "
            "needs IRS consent (IRC 911(e)(2)); the projection assumes it is given"
        )
    return notes


def _period(scenario: Scenario, owner: OwnerId, year: int) -> tuple[date, date]:
    run = scenario.segment_run(year)
    assert run is not None
    first, last = run
    tl = scenario.location_timeline
    first_claim = tl[first].feie.get(owner)
    last_claim = tl[last].feie.get(owner)
    start = (
        first_claim.arrival_date
        if first_claim is not None and first_claim.arrival_date is not None
        else date(tl[first].start_year, 1, 1)
    )
    end_year = tl[last + 1].start_year - 1 if last + 1 < len(tl) else scenario.horizon_end
    end = (
        last_claim.departure_date
        if last_claim is not None and last_claim.departure_date is not None
        else date(end_year, 12, 31)
    )
    return start, end


def _has_whole_year(start: date, end: date) -> bool:
    first = start.year if start == date(start.year, 1, 1) else start.year + 1
    return date(first, 12, 31) <= end


def feie_person_year(
    scenario: Scenario,
    owner: OwnerId,
    year: int,
    profile: LocationProfile,
    rules: TaxRules,
    *,
    index: Decimal,
    usd_per_unit: Decimal,
) -> FeiePersonYear | None:
    """The person's Form 2555 facts for `year`, or None when the box is not checked."""
    claim = claim_in_force(scenario, owner, year)
    if claim is None:
        return None
    start, end = _period(scenario, owner, year)
    whole_year = _has_whole_year(start, end)
    if claim.test == "auto":
        test = (
            QualifyingTest.BONA_FIDE_RESIDENCE if whole_year else QualifyingTest.PHYSICAL_PRESENCE
        )
    else:
        test = QualifyingTest(claim.test)
    full_days = claim.physical_presence_full_days
    if full_days is None:
        # Arrival and departure days are travel days, not full days.
        full_days = max(min((end - start).days - 1, 365), 0)
    housing_location = profile.feie_housing_location
    if claim.claim_housing_exclusion and housing_location is not None:
        try:
            rules.federal.feie.housing_limits.find(housing_location)
        except KeyError:
            raise ValueError(
                f"{profile.name or profile.id}: housing limit row {housing_location!r} is not in "
                f"the {rules.tax_year} rules' federal.feie.housing_limits"
            ) from None
    days_in_year = 366 if calendar.isleap(year) else 365
    facts = Form2555Input(
        owner=owner,
        elect_exclusion=True,
        elect_housing=claim.claim_housing_exclusion,
        tax_home_in_foreign_country=not profile.us_resident,
        test=test,
        bona_fide_resident_full_tax_year=whole_year,
        physical_presence_full_days=full_days if test is QualifyingTest.PHYSICAL_PRESENCE else None,
        qualifying_period_start=start,
        qualifying_period_end=end,
        housing_location=housing_location,
    )
    days = qualifying_days_in_year(facts, year)
    share = (Decimal(days) / days_in_year).quantize(Decimal("0.000001"))
    housing = (
        cents(claim.housing_expenses * index * usd_per_unit * share)
        if claim.claim_housing_exclusion
        else ZERO
    )
    facts = facts.model_copy(update={"housing_expenses": housing})
    notes = election_notes(scenario, owner, year)
    trace = TraceEntry(
        step=f"feie_claim_{owner}",
        description=(
            f"{owner}: Form 2555 claimed at {profile.name or profile.id}; "
            f"{test.value.replace('_', ' ')} test"
            + (
                " (auto: the stay includes a whole calendar year)"
                if claim.test == "auto" and whole_year
                else ""
            )
            + (
                " (auto: no whole calendar year abroad)"
                if claim.test == "auto" and not whole_year
                else ""
            )
            + f"; qualifying period {start.isoformat()} to {end.isoformat()}; foreign wages = "
            "W-2 wages x qualifying days / days in the year. "
            + REVOCATION_RULE
            + "".join(f". {n}" for n in notes)
        ),
        rules={
            "federal.feie.max_exclusion": show(rules.federal.feie.max_exclusion.value),
            **(
                {"location.feie_housing_location": housing_location}
                if claim.claim_housing_exclusion and housing_location
                else {}
            ),
        },
        lines={
            "qualifying_days": Decimal(days),
            "days_in_year": Decimal(days_in_year),
            "wage_share": share,
            "physical_presence_full_days": Decimal(full_days),
            "housing_expenses": housing,
        },
    )
    return FeiePersonYear(
        facts=facts,
        wage_share=share,
        claim=claim,
        period_start=start,
        period_end=end,
        notes=notes,
        trace=trace,
    )


__all__ = [
    "REVOCATION_RULE",
    "FeiePersonYear",
    "claim_in_force",
    "election_notes",
    "feie_person_year",
]
