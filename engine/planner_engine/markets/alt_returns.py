"""Annual return of an alternative holding in a market run.

Every run type gives the holding its assumption return: inflation + real return - holding cost
(`accounts.alternatives.alt_rate`). Only a Monte Carlo run adds independent annual noise: a
lognormal factor with the preset volatility whose arithmetic mean is the assumption return (the
mean is preserved, the return never falls below -100%). Historical replay, bootstrap and stress
runs use the assumption return: there is no history for these assets in the bundled data.

The noise is a pure function of (path key, account id, year), so a seed reproduces it and the
path generators' own random draws are untouched.
"""

from __future__ import annotations

import math
import random
from decimal import Decimal

from planner_engine.accounts.alternatives import alt_rate
from planner_engine.accounts.models import AlternativeAccount


def alt_return(
    account: AlternativeAccount,
    inflation: Decimal,
    noise_key: str | None,
    year: int,
    *,
    noisy: bool,
) -> Decimal:
    mean = alt_rate(account, inflation)
    if not noisy or noise_key is None or account.volatility == 0 or mean <= -1:
        return mean
    m, s = float(mean), float(account.volatility)
    var = math.log1p((s / (1 + m)) ** 2)
    z = random.Random(f"{noise_key}:alt:{account.id}:{year}").gauss(0.0, 1.0)
    return Decimal(f"{math.expm1(math.log1p(m) - var / 2 + math.sqrt(var) * z):.6f}")
