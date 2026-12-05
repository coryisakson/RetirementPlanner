# Brokerage account: dividend & gain yield inputs + annual realized gains

Read CLAUDE.md first.

## User request (verbatim)

> for the brokerage account type I also want to add a percentage for average taxable
> dividends and gains so we can model the impact of those together with the taxable
> accounts when comparing and evaluating withdrawl strategies

## What already exists (do not rebuild)

- `TaxableAccount` (`engine/planner_engine/accounts/models.py`) already has
  `dividend_yield: Share` and `qualified_dividend_share: Share` (default 1), plus
  `balance` and `cost_basis`.
- `engine/planner_engine/accounts/growth.py` already pays dividends each year:
  `dividends = balance * dividend_yield`, `qualified = dividends * qualified_dividend_share`,
  reinvested (balance grows by total return; `cost_basis += dividends`). Dividends flow
  into the tax inputs as Schedule B lines 3a/3b (`engine/planner_engine/step.py` sums
  `g.dividends` / `g.qualified_dividends` into `ordinary_dividends` / `qualified_dividends`).
- The tax inputs already carry `short_term_capital_gain` (Schedule D line 7, net) and
  `long_term_capital_gain` (Schedule D line 15, net, incl. capital-gain distributions)
  (`engine/planner_engine/tax/inputs.py`) — but nothing populates them from an annual
  account-level event today; only taxable withdrawals (`_draw_taxable`) feed gains.
- UI gap: `web/src/ScenarioForm.tsx` `BALANCE_FIELDS.taxable` exposes only Balance and
  Cost basis. `dividend_yield` / `qualified_dividend_share` are NOT editable in the web
  UI even though saved plans carry them (they were seeded via the API). The Strategy
  views already show a "Qualified dividends and capital gains" waterfall row.

## Scope

### 1. Engine — annual realized gains on taxable accounts

- Add `realized_gain_yield: Share = ZERO` to `TaxableAccount` (fraction of the balance
  realized as long-term capital gains each year). Default 0.
- In the growth path (wherever `dividend_yield` is applied), compute
  `realized_gains = balance * realized_gain_yield`; reinvest: balance grows by total
  return plus realized gains, and `cost_basis += realized_gains` (same treatment as
  dividends — basis rises, future withdrawal gains fall).
- Feed the year's realized gains into the tax input `long_term_capital_gain`
  (Schedule D line 15). Check how `_draw_taxable` populates that line and ADD the
  account-level realized gains to the same annual total — do not overwrite, and do not
  double count (withdrawal gains and annual realized gains are separate events).
- The gains must flow through the existing tax engine: taxed at LTCG rates, included in
  AGI/MAGI (so the ACA/CSR/Medicaid/IRMAA cliff machinery sees them), and never in the
  FEIE (FEIE excludes earned income only).
- Validation: yields are fractions in [0, 1]; reject negative.

### 2. UI — taxable account inputs

In `web/src/ScenarioForm.tsx` (plus `web/src/api.ts` types and the save payload), for
accounts of kind `taxable`, expose three percent inputs using the existing `PercentInput`
component (the `roth_percentage` / stock-mix pattern):

- "Average dividend yield (%)" → `dividend_yield`
- "Qualified dividend share (%)" → `qualified_dividend_share` (default 100%)
- "Average realized gain yield (%)" → `realized_gain_yield`

No migration and no overwriting: existing saved plans keep their stored `dividend_yield`
values (now editable instead of invisible); `realized_gain_yield` defaults to 0 for
existing accounts.

### 3. Strategy-comparison impact

Verify the Comparison tab and the strategy evaluation reflect the annual taxable-account
distributions (dividends + realized gains) in tax, AGI/MAGI and cliff flags. Dividends
already flow; realized gains follow the same path once wired. Do not build a new panel —
but if the comparison output visibly ignores taxable-account tax drag, fix it or report
what blocks it.

### 4. Out of scope (do not build)

- Short-term vs long-term split (one long-term yield only).
- Per-asset-class yields; yields derived from the stock/bond mix.
- Tax-loss harvesting, wash sales, distribution payout (reinvest-only).
- Any change to withdrawal-time gain treatment, including the basis step-up at death.
- State-specific gain rules beyond what the existing state tax handling already does.

## Invariants (hard)

- With `realized_gain_yield = 0` and `dividend_yield = 0`, projections are identical to
  `main` (property test).
- Existing saved plans (dividend_yield set, realized_gain_yield absent) project exactly
  as before — the new field defaults to 0 on load.
- `qualified_dividends <= ordinary_dividends` validation still holds.
- No existing plan data is mutated by loading or projecting.

## Tests

- Unit: growth produces realized gains and raises `cost_basis`; Schedule D line 15 is
  populated with account-level gains added to any withdrawal gains; MAGI includes them.
- Property: default-invariance (zero yields → identical output); qualified ≤ ordinary.
- API/UI: the three fields are exposed, persist, and round-trip through save/load.

## Modeling note (for rule strings / docs)

Realized gains are taxed as long-term capital gains in the year realized (the user's
"average" assumption), reinvested, and raise basis — consistent with the existing
dividend treatment. Cite Schedule D line 15 in any rule text.
