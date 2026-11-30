"""Location profile: the part step 8 needs (US-resident rules, poverty-guideline area, Medicaid).

A profile is user-editable data stored with the scenario, not code. Each state policy value is a
sourced `Leaf` like the rule tables: a value with `source` and `verified`, or `null` with a
`TODO(verify)` note. Local tax, special regimes, treaty credits, health and living costs, FX and
inheritance tax come in build step 9.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field

from planner_engine.rules.models import Leaf
from planner_engine.tax.common import Frozen

# Which HHS poverty-guideline table applies (`poverty_guidelines.<area>` in the rules).
FplArea = Literal["contiguous_48_and_dc", "alaska", "hawaii"]


class LocationProfile(Frozen):
    id: Annotated[str, Field(min_length=1, max_length=80)]
    name: str = ""
    country: Annotated[str, Field(pattern=r"^[A-Z]{2}$")] = "US"
    region: str | None = None  # e.g. the US state code "ID"
    # US-resident rules (ACA marketplace, Medicaid) apply in years at this location. Medicare and
    # IRMAA follow enrolment, not residence, so they apply either way.
    us_resident: bool = True
    fpl_area: FplArea = "contiguous_48_and_dc"
    # True: the state covers the ACA adult group (42 CFR 435.119), so adults 19-64 qualify up to
    # 133% FPL plus the 5% disregard. False: no adult-group coverage. Null: unknown, Medicaid is
    # not evaluated (nothing else is blocked).
    medicaid_expansion: Leaf[bool]
