# TASK: Withdrawal summary by account (plan Task 1)

Follow the repo's CLAUDE.md. This is ONE task from an approved plan — do ONLY this task.

## Scope
Implement a collapsible **"Withdrawals by account"** summary that aggregates withdrawal
amounts per account and per account type over the whole projection horizon, and mount it
on BOTH output tabs (Projection and Strategy).

**Out of scope — do not touch:**
- Collapsing the year-detail sections (plan Task 2)
- The year-detail layout collision fix / friendly account labels (plan Task 3)
- Whole-row click behavior and hint text (plan Task 4), BalanceChart hover amounts (plan Task 5)
- The SOFA exemption (plan Task 6) — engine/schema work, separate run
- `engine/`, `api/`, `rules/`, saved plan data, contribution limits, tax math. **Frontend-only.**

## Privacy
Never read, copy or print real/saved plan data. All fixtures synthetic. The bundled sample
plan is fine for manual checks.

## Context (grounded facts — verify; line numbers may have drifted)
- Full plan: `/opt/data/.hermes/plans/2026-12-06_085533-withdrawal-details-collapsible.md`
  (Task 1 is the source of truth; the steps below are copied from it).
- Existing per-account withdrawal table (year detail, "Withdrawals by source"):
  `web/src/YearTable.tsx` ~292-319. `WithdrawalLine` type: `web/src/api.ts` ~681
  (`account_id`, `purpose`, `treatment`, `amount`, `taxable` — amounts are strings).
- Reuse, don't reinvent: `KIND_LABELS` (BalanceChart.tsx ~30-37) and `accountLabel()`
  (~58) for display names/type labels; `money()` from `web/src/format.ts` for amounts.
- Fixture style: `web/src/testFixtures.ts`, `YearTable.test.ts`.
- Engine treatment vocabulary: `ordinary | qualified_roth | nonqualified_roth | basis |
  capital_gain | hsa_medical` — confirm against `api.ts`; the plan's example fixture
  values (`ordinary_income`, `tax_free`) were illustrative, use the real ones.
- Account shape: stored scenarios wrap accounts as `{account: {...}, asset_mix,
  contributions, current_employer}` while the UI draft may be flat — handle both
  (`entry.account ?? entry`).

## Step 1: Write the failing test (`web/src/WithdrawalSummary.test.tsx`)
Fixture rows use the real YearRow withdrawal shape; amounts are strings. Sketch:

```tsx
const rows = [
  { withdrawals: [
      { account_id: "a1", purpose: "spending", treatment: "ordinary", amount: "10000.00", taxable: "10000.00" },
      { account_id: "a2", purpose: "spending", treatment: "qualified_roth", amount: "5000.00", taxable: "0.00" } ] },
  { withdrawals: [
      { account_id: "a1", purpose: "spending", treatment: "ordinary", amount: "2500.00", taxable: "2500.00" } ] },
] as never[];
const accounts = new Map([["a1", { name: "John 401(k)", kind: "pretax" }], ["a2", { name: "Joint Roth", kind: "roth" }]]);
// expect: by-account totals a1=12,500 and a2=5,000; by-kind subtotals pretax=12,500 roth=5,000;
// unknown account_id falls back to printing the id; component starts collapsed (<details> without open).
```

## Step 2: Run to verify failure
`cd web && npx vitest run src/WithdrawalSummary.test.tsx` → FAIL (module not found).

## Step 3: Implement `web/src/WithdrawalSummary.tsx`
Sketch (match real types/helpers from `api.ts`; do not reinvent formatting):

```tsx
import { useMemo } from "react";
import type { ProjectionResult } from "./api"; // exact type names per api.ts

export interface AccountMeta { name: string; kind: string }

export default function WithdrawalSummary({ result, accounts }: {
  result: ProjectionResult; accounts: Map<string, AccountMeta>;
}) {
  const { byAccount, byKind } = useMemo(() => {
    const acct = new Map<string, number>();
    const kind = new Map<string, number>();
    for (const row of result.rows) for (const w of row.withdrawals) {
      const amt = Number(w.amount);
      acct.set(w.account_id, (acct.get(w.account_id) ?? 0) + amt);
      const meta = accounts.get(w.account_id);
      if (meta) kind.set(meta.kind, (kind.get(meta.kind) ?? 0) + amt);
    }
    return { byAccount: [...acct.entries()].sort((a, b) => b[1] - a[1]), byKind }
  }, [result, accounts]);

  return (
    <details className="withdrawal-summary">
      <summary>Withdrawals by account (whole horizon)</summary>
      {/* two .mini tables: by account (name+kind via accounts map, fallback account_id,
          total, share of withdrawals_total) and by account type (pretax/roth/taxable/
          hsa/... subtotals); muted help line noting the per-year breakdown lives in
          each year's expanded detail */}
    </details>
  );
}
```

Use the `table.mini` / `dl.lines` class conventions from `YearTable.tsx` and existing
styles so it matches the app's look without new CSS if possible.

## Step 4: Mount in `ProjectionPage.tsx` on BOTH output tabs
Above `<YearTable ...>` in the projection section (~line 624) and inside the strategy
section near the chosen-policy callout (~line 636-642) — same component, same `result`
data, no duplication. Build the `Map<string, AccountMeta>` from the page's scenario
accounts using `accountLabel()` and `KIND_LABELS` from `BalanceChart.tsx`. Handle the
wrapped-vs-flat account shape (see Context).

## Step 5: Run test to verify pass
`cd web && npx vitest run src/WithdrawalSummary.test.tsx`.

## Step 6: Full check + commit
`make check` from repo root must be fully green (pytest 652 passing, none deleted or
weakened; vitest 94 + your new tests; prettier clean — run `cd web && npx prettier --write`
on files you touched if the check complains). Then commit:
`git commit -m "Withdrawals by account summary (collapsed by default)"`

## Acceptance
- Component starts collapsed; totals by account sorted desc; per-kind subtotals; unknown
  ids fall back to the raw id; amounts formatted with `money()`.
- Mounted on both Projection and Strategy tabs from the same result data.
- `make check` exit 0.
- Do NOT push. Leave commits on the branch `cc/withdrawal-details`.
- Never `git stash`. Do not modify saved plan data or start any server.
- Finish with a short report: what changed, what you verified, what is left.