"""Market-model settings saved with a plan version (schema 8).

The default model is "fixed": the scenario's fixed returns and inflation, exactly as before
step 12. Every parameter here is a user assumption, not a forecast; the defaults are statistics
of the bundled historical dataset (see `paths.default_parameters`) or illustrative values named
as such.
"""

from __future__ import annotations

import math
from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from planner_engine.accounts.money import Share
from planner_engine.tax.common import Frozen

Factor = Literal["stocks", "bonds", "cash", "real_estate", "inflation", "fx"]
FACTORS: tuple[Factor, ...] = ("stocks", "bonds", "cash", "real_estate", "inflation", "fx")

MarketModel = Literal["fixed", "lognormal", "bootstrap", "historical", "stress"]
StressName = Literal[
    "crash_early", "great_depression", "stagflation", "lost_decade", "high_inflation", "weak_dollar"
]
STRESS_NAMES: tuple[StressName, ...] = (
    "crash_early",
    "great_depression",
    "stagflation",
    "lost_decade",
    "high_inflation",
    "weak_dollar",
)

MAX_PATHS = 10_000


def cholesky(matrix: list[list[float]]) -> list[list[float]]:
    """Lower-triangular L with L L^T = matrix; raises for a matrix that is not positive
    semi-definite (beyond rounding)."""
    n = len(matrix)
    low = [[0.0] * n for _ in range(n)]
    for i in range(n):
        for j in range(i + 1):
            s = sum(low[i][k] * low[j][k] for k in range(j))
            if i == j:
                d = matrix[i][i] - s
                if d < -1e-9:
                    raise ValueError("the correlation matrix is not positive semi-definite")
                low[i][j] = math.sqrt(max(d, 0.0))
            else:
                low[i][j] = (matrix[i][j] - s) / low[j][j] if low[j][j] > 1e-12 else 0.0
    return low


class MonteCarloParameters(Frozen):
    """Annual arithmetic mean and standard deviation of each factor's rate, and the correlation
    matrix (in `FACTORS` order) of their log changes. "fx" is the change in US dollars per unit
    of local currency."""

    mean: dict[Factor, Annotated[Decimal, Field(gt=-0.9, lt=1)]]
    vol: dict[Factor, Annotated[Decimal, Field(ge=0, le=2)]]
    correlation: tuple[tuple[Annotated[Decimal, Field(ge=-1, le=1)], ...], ...]
    source: str = ""

    @model_validator(mode="after")
    def _shape(self) -> Self:
        for name, d in (("mean", self.mean), ("vol", self.vol)):
            missing = [f for f in FACTORS if f not in d]
            if missing:
                raise ValueError(f"{name} needed for {', '.join(missing)}")
        n = len(FACTORS)
        c = self.correlation
        if len(c) != n or any(len(row) != n for row in c):
            raise ValueError(f"the correlation matrix must be {n} x {n} ({', '.join(FACTORS)})")
        for i in range(n):
            if c[i][i] != 1:
                raise ValueError("the correlation matrix needs 1 on the diagonal")
            for j in range(i):
                if c[i][j] != c[j][i]:
                    raise ValueError("the correlation matrix must be symmetric")
        cholesky([[float(x) for x in row] for row in c])
        return self


class MarketSettings(Frozen):
    """How returns are generated for Monte Carlo, replay and stress runs."""

    model: MarketModel = "fixed"
    paths: Annotated[int, Field(ge=1, le=MAX_PATHS)] = 1000
    seed: Annotated[int, Field(ge=0, le=2**63 - 1)] = 1
    # Lognormal: None = statistics of the bundled dataset (`paths.default_parameters`).
    parameters: MonteCarloParameters | None = None
    student_t_df: Annotated[int, Field(ge=3, le=100)] | None = None  # fat tails
    shock_probability: Share = Decimal(0)  # chance of a bear-market shock to stocks each year
    shock_return: Annotated[Decimal, Field(gt=-1, le=0)] = Decimal("-0.25")
    # Bootstrap: blocks of consecutive dataset years (1 = independent years).
    bootstrap_block: Annotated[int, Field(ge=1, le=30)] = 5
    # Dataset window for bootstrap and historical replay (None: the whole dataset).
    history_first_year: int | None = None
    history_last_year: int | None = None
    # Historical: one start year, or None for every rolling start year in the window.
    replay_start_year: int | None = None
    # Historical: continue from the window's first year after its last (else only start years
    # with a complete window run).
    replay_wrap: bool = False
    stress: tuple[StressName, ...] = STRESS_NAMES

    @model_validator(mode="after")
    def _window(self) -> Self:
        f, last = self.history_first_year, self.history_last_year
        if f is not None and last is not None and f > last:
            raise ValueError("history_first_year is after history_last_year")
        return self
