"""Return paths for Monte Carlo, block bootstrap, historical replay and stress tests.

Every generator returns `YearlyPath`s covering `years` calendar years from `start_year`.

Randomness: path i of a run with seed S draws from its own `random.Random(f"{S}:{i}")`, so a path
does not depend on how many paths run, in which order or in which process, and two runs with the
same seed (e.g. two withdrawal strategies) see identical paths (a paired comparison). Draws are
floats (growth-rate math) rounded to 6 decimals into `Decimal`.

Lognormal model: each year, the six factors' log changes `ln(1 + x)` are jointly normal with the
correlation matrix; each factor's lognormal is set so its arithmetic mean and standard deviation
match the parameters. With Student-t fat tails the normal draws share one chi-square scale (a
multivariate t with the same variance). A bear-market shock multiplies the stock return by
(1 + shock_return) with the given probability each year (it lowers the mean; nothing offsets it).
"""

from __future__ import annotations

import math
import random
import statistics
from collections.abc import Mapping, Sequence
from decimal import Decimal

from planner_engine.markets.history import HistoricalSeries, HistoricalYear
from planner_engine.markets.models import (
    FACTORS,
    MarketSettings,
    MonteCarloParameters,
    StressName,
    cholesky,
)
from planner_engine.markets.returns import ASSET_CLASSES, AssetClass, YearlyPath

# Default windows of the dataset statistics (user-editable afterwards).
PARAMETER_FIRST_YEAR = 1928
FX_FIRST_YEAR = 1972  # floating exchange rates (Bretton Woods ended 1971-73)

Q6 = Decimal("0.000001")


def _d(x: float) -> Decimal:
    return Decimal(f"{x:.6f}")


def _q4(x: float) -> Decimal:
    return Decimal(f"{x:.4f}")


def default_parameters(series: HistoricalSeries) -> MonteCarloParameters:
    """Statistics of the bundled dataset, as editable defaults (not forecasts).

    Stocks, bonds, cash, real estate and inflation: arithmetic mean and sample standard deviation
    of the annual rates, and correlations of their log changes, over 1928 to the dataset's last
    year. FX: the standard deviation of the euro-proxy change over the floating-rate years from
    1972, with a mean change of 0 and no correlation with the other factors (assumptions).
    """
    first = max(PARAMETER_FIRST_YEAR, series.first_year)
    window = series.window(first, series.last_year)
    cols: dict[str, list[float]] = {
        **{c: [float(y.returns[c]) for y in window] for c in ASSET_CLASSES},
        "inflation": [float(y.inflation) for y in window],
    }
    fx = [
        float(y.fx_change)
        for y in series.years
        if y.year >= FX_FIRST_YEAR and y.fx_change is not None
    ]
    mean = {f: _q4(statistics.fmean(v)) for f, v in cols.items()}
    vol = {f: _q4(statistics.stdev(v)) for f, v in cols.items()}
    mean["fx"] = Decimal("0.0000")
    vol["fx"] = _q4(statistics.stdev(fx)) if len(fx) > 1 else Decimal(0)
    logs = {f: [math.log1p(x) for x in v] for f, v in cols.items()}
    n = len(FACTORS)
    corr = [[Decimal(1) if i == j else Decimal(0) for j in range(n)] for i in range(n)]
    names = list(cols)
    for i, a in enumerate(names):
        for j, b in enumerate(names):
            if i < j:
                corr[i][j] = corr[j][i] = _q4(statistics.correlation(logs[a], logs[b]))
    return MonteCarloParameters(
        mean=mean,  # type: ignore[arg-type]
        vol=vol,  # type: ignore[arg-type]
        correlation=tuple(tuple(r) for r in corr),
        source=(
            f"Computed from {series.name}, {first}-{series.last_year}: arithmetic mean and "
            "standard deviation of annual rates, correlations of log changes. FX: volatility "
            f"of the euro-proxy change {FX_FIRST_YEAR}-{series.last_year}; mean 0 and no "
            "correlation assumed. Historical statistics used as assumptions, not forecasts."
        ),
    )


class LognormalModel:
    """Correlated lognormal (optionally Student-t) annual factors."""

    def __init__(
        self,
        params: MonteCarloParameters,
        *,
        student_t_df: int | None = None,
        shock_probability: Decimal = Decimal(0),
        shock_return: Decimal = Decimal("-0.25"),
    ) -> None:
        self.params = params
        self.df = student_t_df
        self.shock_p = float(shock_probability)
        self.shock = float(shock_return)
        self.mu: list[float] = []
        self.sigma: list[float] = []
        for f in FACTORS:
            m, s = float(params.mean[f]), float(params.vol[f])
            var = math.log1p((s / (1 + m)) ** 2)
            self.sigma.append(math.sqrt(var))
            self.mu.append(math.log1p(m) - var / 2)
        self.chol = cholesky([[float(x) for x in row] for row in params.correlation])

    def draw_year(self, rng: random.Random) -> list[float]:
        """One year's rates in `FACTORS` order. The draws per year are always the same count
        (6 normals, 1 chi-square when t, 1 uniform), so paths stay aligned across settings."""
        n = len(FACTORS)
        eps = [rng.gauss(0.0, 1.0) for _ in range(n)]
        z = [sum(self.chol[i][k] * eps[k] for k in range(i + 1)) for i in range(n)]
        if self.df is not None:
            g = rng.gammavariate(self.df / 2, 2.0)
            scale = math.sqrt((self.df - 2) / g)
            z = [x * scale for x in z]
        u = rng.random()
        out = [math.expm1(self.mu[i] + self.sigma[i] * z[i]) for i in range(n)]
        if u < self.shock_p:
            out[0] = (1 + out[0]) * (1 + self.shock) - 1
        return out

    def path(self, seed: int, index: int, start_year: int, years: int) -> YearlyPath:
        rng = random.Random(f"{seed}:{index}")
        rates: list[Mapping[AssetClass, Decimal]] = []
        infl: list[Decimal | None] = []
        fx: list[Decimal | None] = []
        for _ in range(years):
            v = self.draw_year(rng)
            rates.append({c: _d(v[k]) for k, c in enumerate(ASSET_CLASSES)})
            infl.append(_d(v[4]))
            fx.append(_d(v[5]))
        tail = f", Student-t {self.df}" if self.df else ""
        if self.shock_p:
            tail += f", shocks {self.shock_p:.0%} at {self.shock:.0%}"
        return YearlyPath(
            label=f"lognormal Monte Carlo seed {seed} path {index}{tail}",
            start_year=start_year,
            rates=tuple(rates),
            inflation=tuple(infl),
            fx_change=tuple(fx),
            alt_noise_key=f"{seed}:{index}",
        )


def _from_history(
    label: str, start_year: int, picked: Sequence[HistoricalYear], origin: int | None = None
) -> YearlyPath:
    return YearlyPath(
        label=label,
        start_year=start_year,
        rates=tuple(dict(y.returns) for y in picked),
        inflation=tuple(y.inflation for y in picked),
        fx_change=tuple(y.fx_change for y in picked),
        origin_year=origin,
    )


def _window(series: HistoricalSeries, settings: MarketSettings) -> tuple[HistoricalYear, ...]:
    first = settings.history_first_year or series.first_year
    last = settings.history_last_year or series.last_year
    return series.window(first, last)


def bootstrap_path(
    series: HistoricalSeries,
    settings: MarketSettings,
    index: int,
    start_year: int,
    years: int,
) -> YearlyPath:
    """Blocks of `bootstrap_block` consecutive dataset years (circular in the window), each
    block starting at a uniformly drawn year, until the horizon is filled."""
    window = _window(series, settings)
    rng = random.Random(f"{settings.seed}:{index}")
    picked: list[HistoricalYear] = []
    starts: list[int] = []
    while len(picked) < years:
        s = rng.randrange(len(window))
        starts.append(window[s].year)
        picked.extend(window[(s + k) % len(window)] for k in range(settings.bootstrap_block))
    return _from_history(
        f"block bootstrap ({settings.bootstrap_block}-year blocks, {window[0].year}-"
        f"{window[-1].year}) seed {settings.seed} path {index}",
        start_year,
        picked[:years],
    )


def replay_start_years(series: HistoricalSeries, settings: MarketSettings, years: int) -> list[int]:
    window = _window(series, settings)
    first, last = window[0].year, window[-1].year
    if settings.replay_start_year is not None:
        s = settings.replay_start_year
        if not first <= s <= last:
            raise ValueError(f"replay start year {s} is outside the dataset window {first}-{last}")
        if not settings.replay_wrap and s + years - 1 > last:
            raise ValueError(
                f"a replay from {s} needs {years} years to {s + years - 1}, past the dataset's "
                f"{last}; turn on wrap-around or pick an earlier start year"
            )
        return [s]
    if settings.replay_wrap:
        return list(range(first, last + 1))
    out = list(range(first, last - years + 2))
    if not out:
        raise ValueError(
            f"the plan's {years} years are longer than the dataset window {first}-{last}; turn "
            "on wrap-around"
        )
    return out


def replay_path(
    series: HistoricalSeries,
    settings: MarketSettings,
    first_year: int,
    start_year: int,
    years: int,
) -> YearlyPath:
    """The dataset's actual sequence from `first_year` (wrapping to the window's start)."""
    window = _window(series, settings)
    i0 = first_year - window[0].year
    picked = [window[(i0 + k) % len(window)] for k in range(years)]
    wraps = i0 + years > len(window)
    return _from_history(
        f"historical {first_year}" + (f" (wraps to {window[0].year})" if wraps else ""),
        start_year,
        picked,
        first_year,
    )


# --- stress tests ---------------------------------------------------------------------------------

STRESS: dict[StressName, tuple[str, str]] = {
    "crash_early": (
        "Crash in years 1-3",
        "The dataset's 2000-2002 returns and inflation (dot-com crash) in the first three years, "
        "then the fixed assumptions: sequence-of-returns risk at retirement.",
    ),
    "great_depression": (
        "Great Depression start",
        "The dataset's 1929-1932 returns and inflation in the first four years, then the fixed "
        "assumptions.",
    ),
    "stagflation": (
        "Stagflation (1973-1982)",
        "The dataset's 1973-1982 returns and inflation in the first ten years, then the fixed "
        "assumptions.",
    ),
    "lost_decade": (
        "Lost decade (2000-2009)",
        "The dataset's 2000-2009 returns and inflation in the first ten years, then the fixed "
        "assumptions.",
    ),
    "high_inflation": (
        "High-inflation decade",
        "Illustrative: inflation 5 points above the assumption for ten years with the fixed "
        "nominal returns (real returns 5 points lower), then the fixed assumptions.",
    ),
    "weak_dollar": (
        "Weak-dollar decade",
        "Illustrative: US dollars per unit of local currency rise 4% a year for ten years "
        "(about +48%), so local-currency costs take more dollars; fixed returns. Affects plans "
        "with a non-USD location only.",
    ),
}
STRESS_WINDOWS: dict[StressName, tuple[int, int]] = {
    "crash_early": (2000, 2002),
    "great_depression": (1929, 1932),
    "stagflation": (1973, 1982),
    "lost_decade": (2000, 2009),
}
HIGH_INFLATION_EXTRA = Decimal("0.05")
WEAK_DOLLAR_CHANGE = Decimal("0.04")
STRESS_YEARS = 10


def stress_path(
    name: StressName,
    series: HistoricalSeries,
    fixed: Mapping[AssetClass, Decimal],
    inflation: Decimal,
    start_year: int,
    years: int,
) -> YearlyPath:
    """A named stress scenario: its years first, then the fixed returns and inflation."""
    rates: list[Mapping[AssetClass, Decimal]] = [dict(fixed) for _ in range(years)]
    infl: list[Decimal | None] = [None] * years
    fx: list[Decimal | None] = [None] * years
    if name in STRESS_WINDOWS:
        first, last = STRESS_WINDOWS[name]
        for k, y in enumerate(series.window(first, last)[:years]):
            rates[k] = dict(y.returns)
            infl[k] = y.inflation
    elif name == "high_inflation":
        for k in range(min(STRESS_YEARS, years)):
            infl[k] = inflation + HIGH_INFLATION_EXTRA
    elif name == "weak_dollar":
        for k in range(min(STRESS_YEARS, years)):
            fx[k] = WEAK_DOLLAR_CHANGE
    return YearlyPath(
        label=f"stress: {STRESS[name][0]}",
        start_year=start_year,
        rates=tuple(rates),
        inflation=tuple(infl),
        fx_change=tuple(fx),
    )


def model_paths(
    settings: MarketSettings,
    series: HistoricalSeries,
    start_year: int,
    years: int,
    *,
    paths: int | None = None,
) -> list[YearlyPath]:
    """The paths of a lognormal, bootstrap or historical run (`paths` overrides the count of the
    random models; historical runs every start year in the window, or the one chosen)."""
    n = paths if paths is not None else settings.paths
    if settings.model == "lognormal":
        model = LognormalModel(
            settings.parameters or default_parameters(series),
            student_t_df=settings.student_t_df,
            shock_probability=settings.shock_probability,
            shock_return=settings.shock_return,
        )
        return [model.path(settings.seed, i, start_year, years) for i in range(n)]
    if settings.model == "bootstrap":
        return [bootstrap_path(series, settings, i, start_year, years) for i in range(n)]
    if settings.model == "historical":
        return [
            replay_path(series, settings, s, start_year, years)
            for s in replay_start_years(series, settings, years)
        ]
    raise ValueError(f"model {settings.model!r} has no random or historical paths")
