"""Step 12 return models: the bundled dataset, lognormal Monte Carlo (statistics, seeds, fat
tails, shocks), block bootstrap, historical replay and stress paths."""

from __future__ import annotations

import math
import statistics
from decimal import Decimal
from pathlib import Path

import pytest

from planner_api.sample import sample_scenario
from planner_engine.markets.fx import FixedFxPath, PathFxPath
from planner_engine.markets.history import (
    HistoricalSeries,
    HistoricalYear,
    parse_history_csv,
)
from planner_engine.markets.models import FACTORS, MarketSettings, MonteCarloParameters
from planner_engine.markets.paths import (
    STRESS_WINDOWS,
    LognormalModel,
    default_parameters,
    model_paths,
    replay_start_years,
    stress_path,
)
from planner_engine.markets.returns import ASSET_CLASSES, InflationIndex, YearlyPath
from planner_engine.projection import Scenario, project
from planner_engine.rules import TaxRules, load_rules_file

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
CSV = ROOT / "data" / "historical" / "jst_usa_annual.csv"


@pytest.fixture(scope="module")
def history() -> HistoricalSeries:
    return parse_history_csv(CSV.read_text(), name="JST R6 USA", source="data/historical")


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def _params(**over: object) -> MonteCarloParameters:
    n = len(FACTORS)
    corr = [[D(1) if i == j else D(0) for j in range(n)] for i in range(n)]
    corr[0][1] = corr[1][0] = D("0.5")  # stocks-bonds
    return MonteCarloParameters(
        mean={"stocks": D("0.08"), "bonds": D("0.04"), "cash": D("0.02"),
              "real_estate": D("0.05"), "inflation": D("0.03"), "fx": D(0)},
        vol={"stocks": D("0.18"), "bonds": D("0.07"), "cash": D("0.01"),
             "real_estate": D("0.10"), "inflation": D("0.02"), "fx": D("0.10")},
        correlation=tuple(tuple(r) for r in corr),
        **over,  # type: ignore[arg-type]
    )  # fmt: skip


# --- dataset ----------------------------------------------------------------------------------


def test_bundled_dataset_parses_with_known_values(history: HistoricalSeries) -> None:
    assert (history.first_year, history.last_year) == (1891, 2020)
    y2008 = history.year(2008)
    assert y2008.returns["stocks"] == D("-0.387549")  # JST eq_tr USA 2008
    assert y2008.inflation == D("0.038411")  # CPI 159.8282 / 153.9161 - 1
    assert history.year(1950).fx_change is None  # no market FX before 1951
    assert history.year(2020).fx_change == D("0.092309")


def test_dataset_source_and_licence_ship_with_it() -> None:
    src = (ROOT / "data" / "historical" / "SOURCE.md").read_text()
    assert "https://www.macrohistory.net/database/" in src and "2026-12-01" in src
    assert "CC BY-NC-SA 4.0" in src or "NonCommercial-ShareAlike" in src
    assert "Creative Commons" in (ROOT / "data" / "historical" / "LICENCE.md").read_text()


def test_dataset_rejects_gaps_and_bad_columns() -> None:
    year = HistoricalYear(1, {c: D(0) for c in ASSET_CLASSES}, D(0), None)
    with pytest.raises(ValueError, match="consecutive"):
        HistoricalSeries("x", "x", (year, HistoricalYear(3, year.returns, D(0), None)))
    with pytest.raises(ValueError, match="columns"):
        parse_history_csv("year,stocks\n2000,0.1\n", name="x", source="x")


def test_default_parameters_are_dataset_statistics(history: HistoricalSeries) -> None:
    p = default_parameters(history)
    stocks = [float(history.year(y).returns["stocks"]) for y in range(1928, 2021)]
    assert p.mean["stocks"] == D(f"{statistics.fmean(stocks):.4f}")
    assert p.vol["stocks"] == D(f"{statistics.stdev(stocks):.4f}")
    assert p.mean["fx"] == 0 and all(p.correlation[5][j] == 0 for j in range(5))
    assert "not forecasts" in p.source and "1928-2020" in p.source


# --- lognormal Monte Carlo --------------------------------------------------------------------


def _draws(model: LognormalModel, seed: int, paths: int, years: int) -> list[list[float]]:
    out: list[list[float]] = []
    for i in range(paths):
        p = model.path(seed, i, 2026, years)
        for k in range(years):
            r = p.rates[k]
            out.append(
                [*(float(r[c]) for c in ASSET_CLASSES), float(p.inflation[k] or 0),
                 float(p.fx_change[k] or 0)]
            )  # fmt: skip
    return out


def test_lognormal_sample_statistics_match_parameters() -> None:
    """40,000 draws (seed 7): each factor's sample mean and standard deviation within tolerance
    of the parameters, and the stocks-bonds log correlation near 0.5."""
    params = _params()
    rows = _draws(LognormalModel(params), 7, 1000, 40)
    for k, f in enumerate(FACTORS):
        col = [r[k] for r in rows]
        assert abs(statistics.fmean(col) - float(params.mean[f])) < 0.004, f
        assert abs(statistics.stdev(col) - float(params.vol[f])) < 0.004, f
    logs = [[math.log1p(r[0]) for r in rows], [math.log1p(r[1]) for r in rows]]
    assert abs(statistics.correlation(*logs) - 0.5) < 0.02
    assert abs(statistics.correlation([r[0] for r in rows], [r[5] for r in rows])) < 0.02


def test_same_seed_same_paths_different_seed_differs() -> None:
    m = LognormalModel(_params())
    assert m.path(1, 3, 2026, 30) == m.path(1, 3, 2026, 30)
    assert m.path(1, 3, 2026, 30) != m.path(2, 3, 2026, 30)
    assert m.path(1, 3, 2026, 30) != m.path(1, 4, 2026, 30)


def test_path_i_does_not_depend_on_the_number_of_paths(history: HistoricalSeries) -> None:
    """Paired comparison: path i is the same whether 10 or 50 paths run."""
    s = MarketSettings(model="lognormal", seed=11, parameters=_params())
    few = model_paths(s, history, 2026, 20, paths=10)
    many = model_paths(s, history, 2026, 20, paths=50)
    assert few == many[:10]


def test_student_t_keeps_variance_and_fattens_tails() -> None:
    """The shared chi-square scale keeps the log changes' variance (E[(df - 2) / chi2] = 1) and
    gives them positive excess kurtosis."""
    normal = [math.log1p(r[0]) for r in _draws(LognormalModel(_params()), 5, 500, 40)]
    fat = [math.log1p(r[0]) for r in _draws(LognormalModel(_params(), student_t_df=6), 5, 500, 40)]
    assert abs(statistics.stdev(fat) - statistics.stdev(normal)) < 0.01

    def kurt(xs: list[float]) -> float:
        m, s = statistics.fmean(xs), statistics.pstdev(xs)
        return statistics.fmean([((x - m) / s) ** 4 for x in xs]) - 3

    assert kurt(normal) < 0.3 < 1.0 < kurt(fat)


def test_bear_shocks_hit_stocks_only() -> None:
    base = LognormalModel(_params()).path(1, 0, 2026, 5)
    shocked = LognormalModel(_params(), shock_probability=D(1), shock_return=D("-0.25"))
    p = shocked.path(1, 0, 2026, 5)
    for k in range(5):
        expected = (1 + float(base.rates[k]["stocks"])) * 0.75 - 1
        assert abs(float(p.rates[k]["stocks"]) - expected) < 2e-6
        assert p.rates[k]["bonds"] == base.rates[k]["bonds"]


def test_parameters_validate_the_correlation_matrix() -> None:
    base = _params().model_dump()
    bad = [[D(1) if i == j else D(0) for j in range(6)] for i in range(6)]
    for i, j in ((0, 1), (0, 2), (1, 2)):
        bad[i][j] = bad[j][i] = D("-0.9")  # three assets all strongly opposed: impossible
    with pytest.raises(ValueError, match="positive semi-definite"):
        MonteCarloParameters.model_validate({**base, "correlation": bad})
    c = [[D(1) if i == j else D(0) for j in range(6)] for i in range(6)]
    c[0][1] = D("0.3")
    with pytest.raises(ValueError, match="symmetric"):
        MonteCarloParameters.model_validate({**base, "correlation": c})


# --- historical replay and bootstrap -------------------------------------------------------------


def _short_series() -> HistoricalSeries:
    years = tuple(
        HistoricalYear(
            1990 + k,
            {"stocks": D(k) / 10, "bonds": D("0.01"), "cash": D("0.005"), "real_estate": D(0)},
            D("0.02") + D(k) / 100,
            None if k == 0 else D("0.01"),
        )
        for k in range(5)
    )
    return HistoricalSeries("short", "test", years)


def test_historical_replay_rolling_windows_on_a_short_series() -> None:
    """Five years 1990-1994, three-year plans: start years 1990-1992; each path is the actual
    sequence; with wrap-around every year starts one and 1993 continues 1993, 1994, 1990."""
    h = _short_series()
    s = MarketSettings(model="historical")
    assert replay_start_years(h, s, 3) == [1990, 1991, 1992]
    paths = model_paths(s, h, 2026, 3)
    assert [p.label for p in paths] == ["historical 1990", "historical 1991", "historical 1992"]
    assert [p.rates[k]["stocks"] for k in range(3) for p in paths[1:2]] == [
        D("0.1"), D("0.2"), D("0.3"),
    ]  # fmt: skip
    assert paths[1].inflation == (D("0.03"), D("0.04"), D("0.05"))
    wrap = model_paths(MarketSettings(model="historical", replay_wrap=True), h, 2026, 3)
    assert len(wrap) == 5 and wrap[3].label == "historical 1993 (wraps to 1990)"
    assert [r["stocks"] for r in wrap[3].rates] == [D("0.3"), D("0.4"), D("0")]
    with pytest.raises(ValueError, match="wrap-around"):
        model_paths(MarketSettings(model="historical"), h, 2026, 6)
    one = model_paths(MarketSettings(model="historical", replay_start_year=1991), h, 2026, 3)
    assert [p.label for p in one] == ["historical 1991"]
    with pytest.raises(ValueError, match="past the dataset"):
        model_paths(MarketSettings(model="historical", replay_start_year=1993), h, 2026, 3)


def test_replay_uses_that_years_returns_and_inflation(
    history: HistoricalSeries, rules: list[TaxRules]
) -> None:
    """A 1966 retiree: the plan's first year grows at 1966's returns and the second year's prices
    rise by 1966 inflation (the deflator), with the dataset named in the run."""
    scenario = Scenario.model_validate(sample_scenario())
    n = scenario.horizon_end - scenario.start_year + 1
    settings = MarketSettings(model="historical", replay_start_year=1966, replay_wrap=True)
    (path,) = model_paths(settings, history, scenario.start_year, n)
    res = project(scenario, rules, path)
    assert res.return_path == "historical 1966"
    y66, y67 = history.year(1966), history.year(1967)
    assert res.rows[1].deflator == 1 + y66.inflation
    assert res.rows[2].deflator == (1 + y66.inflation) * (1 + y67.inflation)
    cash = res.rows[0].trace  # the cash account earns the 1966 bill rate
    growth = next(t for t in cash if t.step == "growth_cash")
    assert growth.lines["rate"] == y66.returns["cash"]


def test_block_bootstrap_draws_consecutive_blocks(history: HistoricalSeries) -> None:
    s = MarketSettings(model="bootstrap", seed=3, bootstrap_block=4)
    a, b = model_paths(s, history, 2026, 12, paths=2)
    assert a == model_paths(s, history, 2026, 12, paths=1)[0]
    assert a != b
    by_stocks = {y.returns["stocks"]: y.year for y in history.years}
    years = [by_stocks[r["stocks"]] for r in a.rates]
    for k in range(0, 12, 4):  # each block is 4 consecutive dataset years (circular)
        block = years[k : k + 4]
        assert all(
            (block[j + 1] - block[j]) % len(history.years) == 1 for j in range(len(block) - 1)
        )


# --- stress tests -------------------------------------------------------------------------------


def test_stress_paths_are_exact(history: HistoricalSeries) -> None:
    fixed = {"stocks": D("0.06"), "bonds": D("0.035"), "cash": D("0.02"), "real_estate": D("0.04")}
    crash = stress_path("crash_early", history, fixed, D("0.025"), 2026, 30)
    assert STRESS_WINDOWS["crash_early"] == (2000, 2002)
    for k, y in enumerate((2000, 2001, 2002)):
        assert crash.rates[k] == history.year(y).returns
        assert crash.inflation[k] == history.year(y).inflation
    assert crash.rates[3] == fixed and crash.inflation[3] is None
    hi = stress_path("high_inflation", history, fixed, D("0.025"), 2026, 30)
    assert hi.inflation[:10] == (D("0.075"),) * 10 and hi.inflation[10] is None
    assert all(r == fixed for r in hi.rates)
    weak = stress_path("weak_dollar", history, fixed, D("0.025"), 2026, 30)
    assert weak.fx_change[:10] == (D("0.04"),) * 10 and weak.fx_change[10] is None
    stag = stress_path("stagflation", history, fixed, D("0.025"), 2026, 30)
    assert stag.rates[9] == history.year(1982).returns and stag.rates[10] == fixed


def test_path_fx_moves_the_fixed_rate() -> None:
    path = YearlyPath(
        label="fx",
        start_year=2026,
        rates=tuple({c: D(0) for c in ASSET_CLASSES} for _ in range(4)),
        fx_change=(D("0.04"), D("0.04"), None, D("-0.5")),
    )
    fx = PathFxPath(FixedFxPath({"EUR": D("1.10")}), path, 2026)
    assert fx.usd_per_unit(2026, "EUR") == D("1.100000")
    assert fx.usd_per_unit(2028, "EUR") == D("1.189760")  # 1.10 x 1.04^2
    assert fx.usd_per_unit(2029, "EUR") == D("1.189760")  # None: no change in 2028
    assert fx.usd_per_unit(2029, "USD") == 1


def test_inflation_index_fixed_is_the_power_formula() -> None:
    from planner_engine.markets.returns import FixedReturnPath

    rates = {c: D(0) for c in ASSET_CLASSES}
    idx = InflationIndex(FixedReturnPath(rates), D("0.025"), 2026)
    assert not idx.stochastic and idx(7) == D("1.025") ** 7
    path = YearlyPath("p", 2026, (rates, rates, rates), inflation=(D("0.1"), None, D("0.2")))
    idx = InflationIndex(path, D("0.025"), 2026)
    assert idx(0) == 1 and idx(2) == D("1.1") * D("1.025") and idx(3) == idx(2) * D("1.2")
