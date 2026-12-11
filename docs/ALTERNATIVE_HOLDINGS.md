# Alternative holdings

Precious metals, crypto, and art and collectibles as an account kind. Back to the
[README](../README.md); open items are in [Known gaps](KNOWN_GAPS.md).

Every value you enter is your own estimate. Every default below is an **assumption, not a
forecast**. Results are estimates to check with a tax professional.

## What it models

One taxable account kind, **Alternative holdings** (`alternative`). Add one with *Add account* on
the Accounts tab. Each holding has a **preset** that sets a tax class and defaults; every default is
stored on the holding and can be edited.

| Preset | Tax class | Forms |
| --- | --- | --- |
| Gold | collectible | physical, or a metals ETF (GLD/SLV grantor-trust type) |
| Silver | collectible | physical, or a metals ETF |
| Other metals (platinum, palladium) | collectible | physical |
| Crypto (held directly) | property | none |
| Art and collectibles | collectible | none |
| Other | collectible (switchable) | none |

Not modelled: metals inside IRAs, spot Bitcoin or any crypto ETF or fund, mining stocks (enter
those as an ordinary brokerage account), staking or mining income, and historical metals or crypto
data. A holding pays no dividends or interest and takes no yearly contributions or asset mix.

## Tax classes

| Class | Long-term gain | Short-term gain | NIIT |
| --- | --- | --- | --- |
| `collectible` | ordinary rates, never above **28%** | ordinary | yes |
| `property` | the normal 0/15/20% rates | ordinary | yes |

- **Collectible**: physical gold, silver and other metals, shares of a metals grantor trust, art,
  antiques, wine, stamps, coins and classic cars (IRC 408(m) without (m)(3), through IRC
  1(h)(5)). The 28% maximum is IRC 1(h)(1)(F); the Schedule D 28% Rate Gain Worksheet applies it.
  The SPDR Gold Trust prospectus states gain on its shares is taxed as collectibles gain at a
  maximum 28%, and that a lower ordinary rate applies in a lower bracket.
- **Property**: crypto held directly is property, not currency (Notice 2014-21 Q-1; IRS digital
  assets page), so a gain held over a year is a long-term capital gain.
- The 28% is `federal.collectibles_max_rate` in `rules/2026.yaml`, with its source and verified
  date (2026-12-11), listed in `rules/PROVENANCE.md`.

How the collectibles tax is figured (`tax/capital_gains.py`, `tax/federal.py`): the gain is part
of Schedule D line 15, so losses net against other long-term gains and NIIT includes it. It then
leaves the QDCG worksheet and is taxed on top of the rest as the lower of (a) 28% of the gain and
(b) the gain stacked on ordinary income at the ordinary rates. In the 10% and 12% brackets you pay
the ordinary rate; in the 35% bracket you pay 28%. The trace line `collectibles_gain` shows both
figures and the rate applied.

## Defaults

The real return is added to the inflation assumption; volatility is the annual standard deviation
used only where a run draws random returns. The table is `ALT_PRESETS` in
`engine/planner_engine/accounts/alternatives.py`, served to the UI by `GET /api/alt-presets`.

| Preset | Real return | Volatility | Holding cost | Cost to sell | Class |
| --- | --- | --- | --- | --- | --- |
| Gold, physical | +1.0% | 16% | 0.6% | 3% | collectible |
| Gold, ETF | +1.0% | 16% | 0.4% | 0.2% | collectible |
| Silver, physical | +1.0% | 28% | 0.8% | 6% | collectible |
| Silver, ETF | +1.0% | 28% | 0.5% | 0.3% | collectible |
| Other metals | +1.0% | 24% | 0.8% | 6% | collectible |
| Crypto | +2.0% | 65% | 0.3% | 1% | property |
| Art and collectibles | +0.5% | 20% | 1.0% | 15% | collectible |
| Other | +0.0% | 15% | 0% | 5% | collectible |

The crypto default is deliberately **not** based on history: the price history is short and will
not repeat.

## Growth, sales and heirs

- **Growth**: each year the value grows at inflation + real return - holding cost. The holding
  cost lowers the return; it is not a separate cash expense. The trace shows the amount.
- **Sales**: a sale raising cash `P` sells `P / (1 - cost to sell)` of value. The cost to sell
  reduces what you receive. Basis is average cost, reduced in proportion to the value sold. The
  **gain is the proceeds net of the cost to sell, less the basis removed** (a negative gain is a
  loss). Every sale is treated as long-term, as for brokerage today.
- **Where they sit in the withdrawal order**: last in every built-in policy, after the reinvested
  Social Security account (which also draws last). They are sold only when every other account is
  empty, including penalized IRA money. They are in no bracket-fill or cap-fill room. A planned
  strategy withdrawal that names a holding is honoured.
- **Heirs**: basis is stepped up to the value at death (IRC 1014(a)); no cost to sell is applied
  at death, the value is taken as entered. Holdings pass like brokerage in the estate report.
- **Output**: the year table gains an *Alternative holdings* column (and a detail block with
  proceeds, cost to sell, gain by class and the federal tax the sales cause) on plans that have
  holdings; plans without them are unchanged.

## What each run type does

All run types give a holding its assumption return (inflation + real return - holding cost).

| Run | Alternative holdings |
| --- | --- |
| Fixed projection | the assumption return |
| Monte Carlo (lognormal) | the assumption return with independent annual noise at the preset volatility; the mean is preserved and the return never falls below -100%. The noise depends only on the seed, path and year, so a seed reproduces it |
| Historical replay, bootstrap | the assumption return; the result says *alternative holdings use assumptions, not history* |
| Stress tests | the assumption return (same note) |

The recommender, the levers and the optimizer never buy, sell or contribute to a holding, and
they are kept out of the stock/bond allocation plan. The surplus and sale "reinvest" options stay
limited to brokerage and cash.

## Simplifications

- Every sale is long-term; holding periods are not tracked.
- One average-cost pool per holding; lots are not tracked.
- A collectibles loss nets against other long-term gain; the personal-use loss rules are not
  applied.
- With the foreign earned income exclusion, a collectibles gain is taxed at ordinary rates inside
  the Form 2555 stacking, without the 28% cap (flagged in the trace).
- The collectibles tax uses the lower of 28% and the ordinary stacking; the Schedule D worksheet
  can differ slightly when other preferential gains are present.
- Local (state or foreign) tax treats a holding's gain like other capital gains.
