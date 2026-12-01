"""Build `jst_usa_annual.csv` from the Jordà-Schularick-Taylor Macrohistory Database (R6).

Run once at build time (not by the app): download JSTdatasetR6.xlsx from
https://www.macrohistory.net/database/ and run

    python3 -I data/historical/derive_jst.py <path to JSTdatasetR6.xlsx> data/historical

It needs `openpyxl` (not an app dependency). The output keeps the published annual rates as
fractions, rounded to 6 decimals:

- stocks       = eq_tr (USA equity total return, nominal)
- bonds        = bond_tr (USA government bond total return, nominal)
- cash         = bill_rate (USA bill rate)
- real_estate  = housing_tr (USA housing total return, nominal)
- inflation    = cpi[t] / cpi[t-1] - 1 (USA)
- usd_per_eur_change = xrusd_DEU[t-1] / xrusd_DEU[t] - 1: the change in US dollars per unit of
  the German currency (the Deutsche Mark, then the euro at the fixed 1.95583 conversion), the
  dataset's longest euro-area exchange-rate series. Left blank before 1951: the series has
  currency reforms and controlled rates (1923, 1948-49) that are not market moves.

Only years with every rate column present are written (from 1891, the first year of USA housing
returns); the exchange-rate column may be blank. Licence: CC BY-NC-SA 4.0 (see LICENCE.md).
"""

from __future__ import annotations

import csv
import sys
from pathlib import Path

import openpyxl

COLUMNS = ("stocks", "bonds", "cash", "real_estate", "inflation", "usd_per_eur_change")
FX_FROM = 1951


def main(xlsx: str, out_dir: str) -> None:
    wb = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)
    rows = wb["Sheet1"].iter_rows(values_only=True)
    header = list(next(rows))
    col = {name: header.index(name) for name in header if isinstance(name, str)}
    usa: dict[int, tuple[object, ...]] = {}
    deu: dict[int, tuple[object, ...]] = {}
    for r in rows:
        if r[col["iso"]] == "USA":
            usa[int(r[col["year"]])] = r
        elif r[col["iso"]] == "DEU":
            deu[int(r[col["year"]])] = r
    out: list[list[str]] = []
    for year in sorted(usa):
        r, prev = usa[year], usa.get(year - 1)
        d, dprev = deu.get(year), deu.get(year - 1)
        if prev is None:
            continue
        values = {
            "stocks": r[col["eq_tr"]],
            "bonds": r[col["bond_tr"]],
            "cash": r[col["bill_rate"]],
            "real_estate": r[col["housing_tr"]],
            "inflation": None,
            "usd_per_eur_change": None,
        }
        cpi, cpi_prev = r[col["cpi"]], prev[col["cpi"]]
        if isinstance(cpi, float | int) and isinstance(cpi_prev, float | int) and cpi_prev:
            values["inflation"] = cpi / cpi_prev - 1
        if year >= FX_FROM and d is not None and dprev is not None:
            fx, fx_prev = d[col["xrusd"]], dprev[col["xrusd"]]
            if isinstance(fx, float | int) and isinstance(fx_prev, float | int) and fx:
                values["usd_per_eur_change"] = fx_prev / fx - 1
        if any(not isinstance(values[c], float | int) for c in COLUMNS[:-1]):
            continue
        out.append(
            [
                str(year),
                *(
                    f"{float(v):.6f}" if isinstance(v := values[c], float | int) else ""
                    for c in COLUMNS
                ),
            ]
        )
    path = Path(out_dir) / "jst_usa_annual.csv"
    with path.open("w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["year", *COLUMNS])
        w.writerows(out)
    print(f"wrote {len(out)} years ({out[0][0]}-{out[-1][0]}) to {path}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
