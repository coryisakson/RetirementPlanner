# Bundled historical dataset

`jst_usa_annual.csv`: annual US returns, US inflation and the euro-area exchange-rate change,
1891-2020, used by historical replay, block bootstrap, the default Monte Carlo parameters and
the dataset-based stress tests. The app never downloads data; this file ships in the image.

- **Source:** Jordà-Schularick-Taylor Macrohistory Database, release 6 (`JSTdatasetR6.xlsx`),
  https://www.macrohistory.net/database/
- **Downloaded:** 2026-12-01 (file SHA-256
  `c1bb91fe56ea50d4f27af5c0fc897d481e89ae38ce41eaecab62134c9354981d`)
- **Derived by:** `derive_jst.py` in this folder (column mapping in its docstring). Values are
  the published annual figures, rounded to 6 decimals; nothing is adjusted or filled in.
- **Licence:** Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International
  (see `LICENCE.md`). The CSV is a derived work and is shared under the same licence.

## Citation (required by the licence)

Òscar Jordà, Moritz Schularick, and Alan M. Taylor. 2017. "Macrofinancial History and the New
Business Cycle Facts." NBER Macroeconomics Annual 2016, volume 31, edited by Martin Eichenbaum
and Jonathan A. Parker. Chicago: University of Chicago Press.

Rates of return: Òscar Jordà, Katharina Knoll, Dmitry Kuvshinov, Moritz Schularick, and Alan M.
Taylor. 2019. "The Rate of Return on Everything, 1870-2015." Quarterly Journal of Economics,
134(3), 1225-1298.

## Columns

| column | JST variable | meaning |
|---|---|---|
| stocks | `eq_tr` | US equity total return, nominal |
| bonds | `bond_tr` | US government bond total return, nominal |
| cash | `bill_rate` | US bill rate |
| real_estate | `housing_tr` | US housing total return (rent + price), nominal |
| inflation | `cpi` | US CPI change, `cpi[t] / cpi[t-1] - 1` |
| usd_per_eur_change | `xrusd` (DEU) | change in US dollars per Deutsche Mark / euro; blank before 1951 |

## Caveats

- The JST equity series follows the dataset's own index and timing. Some years differ from
  S&P 500 calendar-year total returns (for example 2018: JST +14.2%, S&P 500 about -4.4%;
  2019: JST +8.2%, S&P 500 about +31.5%). Replays use the dataset as published.
- Housing returns are a national house-price and rent index, not a REIT or a single property.
- The exchange-rate column is the German currency against the US dollar (the euro after 1999 at
  the fixed DM conversion), used as the euro proxy. It is blank before 1951 (currency reforms
  and controlled rates); a blank year means no exchange-rate change in a replay.
- The licence is non-commercial: this personal, self-hosted app may bundle it; anyone
  redistributing the app commercially must replace this dataset.
