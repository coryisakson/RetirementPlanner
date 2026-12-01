"""The bundled annual historical dataset (data/historical), parsed from its CSV text.

Pure: the caller reads the file (the API at startup, tests from the repository) and passes the
text and its source note. Values are the dataset's published annual rates as fractions; a blank
exchange-rate change is None.
"""

from __future__ import annotations

import csv
import io
from collections.abc import Mapping
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from planner_engine.markets.returns import ASSET_CLASSES, AssetClass

COLUMNS = ("year", *ASSET_CLASSES, "inflation", "usd_per_eur_change")


@dataclass(frozen=True)
class HistoricalYear:
    year: int
    returns: Mapping[AssetClass, Decimal]
    inflation: Decimal
    fx_change: Decimal | None  # change in US dollars per euro (proxy); None: no data


@dataclass(frozen=True)
class HistoricalSeries:
    name: str
    source: str  # shown with every replay: dataset, URL and licence
    years: tuple[HistoricalYear, ...]

    def __post_init__(self) -> None:
        ys = [y.year for y in self.years]
        if not ys:
            raise ValueError("the historical dataset is empty")
        if ys != list(range(ys[0], ys[0] + len(ys))):
            raise ValueError("the historical dataset must have consecutive years")

    @property
    def first_year(self) -> int:
        return self.years[0].year

    @property
    def last_year(self) -> int:
        return self.years[-1].year

    def year(self, year: int) -> HistoricalYear:
        i = year - self.first_year
        if not 0 <= i < len(self.years):
            raise ValueError(f"{year} is outside the dataset ({self.first_year}-{self.last_year})")
        return self.years[i]

    def window(self, first: int, last: int) -> tuple[HistoricalYear, ...]:
        if first > last:
            raise ValueError("the window's first year is after its last")
        return tuple(self.year(y) for y in range(first, last + 1))


def _dec(text: str, what: str) -> Decimal:
    try:
        return Decimal(text)
    except InvalidOperation:
        raise ValueError(f"historical dataset: {what} is not a number: {text!r}") from None


def parse_history_csv(text: str, *, name: str, source: str) -> HistoricalSeries:
    """Parse the dataset CSV (header: year, stocks, bonds, cash, real_estate, inflation,
    usd_per_eur_change)."""
    reader = csv.DictReader(io.StringIO(text))
    if tuple(reader.fieldnames or ()) != COLUMNS:
        raise ValueError(f"historical dataset columns must be {', '.join(COLUMNS)}")
    years: list[HistoricalYear] = []
    for row in reader:
        y = int(row["year"])
        fx = row["usd_per_eur_change"].strip()
        years.append(
            HistoricalYear(
                year=y,
                returns={c: _dec(row[c], f"{y} {c}") for c in ASSET_CLASSES},
                inflation=_dec(row["inflation"], f"{y} inflation"),
                fx_change=_dec(fx, f"{y} fx") if fx else None,
            )
        )
    return HistoricalSeries(name=name, source=source, years=tuple(years))
