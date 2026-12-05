# Strategy tab: render the tax-minimizing search result

Read CLAUDE.md first.

## User request (verbatim)

> I want to be able to know which accounts to withdrawl from first in the tax minimization
> strategy when brokerage accounts are producing taxable dividends

## What already exists (do not rebuild)

- When `scenario.strategy.withdrawal.kind == "tax_minimizing"`, `project()` runs a candidate
  search (`engine/planner_engine/recommend/search.py`): fixed policies (baseline, proportional,
  pre-tax first, bracket fill at deduction/10%/12%/22%/24% ceilings, with and without pre-RMD
  fill-beyond-need) plus the 0% gains-harvest toggle on the best three, each run through the
  real engine. Score = lifetime federal tax + IRMAA − ACA premium tax credit + terminal tax on
  pre-tax money left. Guards: shortfall years and `trade_off` (after-tax ending balance).
- `ProjectionResult.strategy_search` (`engine/planner_engine/projection/models.py:861`) carries
  `objective`, `candidates` (`CandidateRun`: label, strategy, score, lifetime_federal_tax,
  lifetime_cliff_costs, lifetime_aca_credit, ending_balance, after_tax_ending_balance,
  shortfall_years, trade_off), `chosen`, `runner_up`, `score_gap`, `reason`, `search_space`.
- The API already serializes it: FastAPI `jsonable_encoder` over the dataclass; the frontend
  type exists (`web/src/api.ts` — `StrategySearch` around line 556, `strategy_search?:
  StrategySearch | null` around line 802). **No engine or API changes are needed.** Verify the
  field arrives (fixture/test) before building UI on it.
- `web/src/YearTable.tsx` already renders a per-year "Withdrawals by source" table (account,
  purpose, tax treatment, amount, taxable). Do not rebuild it.
- `web/src/StrategyPanel.tsx` is the input side only (withdrawal-policy selector).
- Candidate scoring is already dividend-aware: candidates run through the real engine and
  dividends flow into the tax inputs; bracket-fill `pretax_room` is computed over the real tax
  computation. A sibling run (branch `cc/brokerage-dividend-gains`) adds annual realized gains
  on taxable accounts — this run must NOT depend on it and must not touch those files.

## Scope

1. **Render `strategy_search` in the Strategy tab** (in `web/src/StrategyViews.tsx` or a new
   component it uses):
   - Prominent summary: chosen policy label, its plain-language withdrawal order (reuse
     `WITHDRAWAL_LABELS` / the strategy's `describe` text so "which accounts come out first"
     is explicit), the `reason`, runner-up and `score_gap`.
   - Candidate comparison table: label, score, lifetime federal tax, cliff costs, ACA credit,
     ending balance, after-tax ending balance, shortfall years, `trade_off` badge. Highlight
     the chosen row; mark the runner-up.
   - `objective` and `search_space` as explanatory text (quote the constants exactly — they
     are the engine's own wording).
   - Render only when `strategy_search` is present (tax_minimizing scenarios). For every other
     strategy kind the UI must behave exactly as today.
2. **Per-year context**: near the year table's "Withdrawals by source" (or as a short note /
   link), show which policy was chosen for this projection, so the per-year account ordering
   can be read as the chosen policy in action.
3. Money formatting: reuse the existing `m()` / Dec formatting helpers. No new number formats.

## Out of scope (do not build)

- Engine, search-space or API changes; new withdrawal policies or ceilings.
- The Comparison tab, realized-gain inputs, dividend/gain yield fields (sibling run owns those).
- Any live-plan figures in fixtures, tests or screenshots — synthetic data only.

## Invariants (hard)

- Non-tax_minimizing scenarios: zero UI change (`strategy_search` absent → today's render).
- No engine/API contract changes. If `strategy_search` somehow does not arrive in the response,
  STOP and report it instead of changing the API.
- `make check` passes (pytest, vitest, ruff, mypy --strict, tsc, eslint, web build).

## Tests

- Vitest component tests with a synthetic `ProjectionResult` carrying `strategy_search`:
  renders chosen + reason + candidate rows; `trade_off` badge appears; chosen row highlighted;
  absent `strategy_search` → current UI unchanged.
- If a Python fixture test is needed to prove the API serializes `strategy_search`, add one
  (synthetic scenario only).
