# Task: ACA Silver (cost-sharing reduction) tier cliffs — run 5

## Goal
Add a new cliff family **"ACA Silver"** that models the ACA cost-sharing-reduction (CSR)
tier cliffs on marketplace silver plans. The user's priority cliff is the **200% FPL line
where Silver-87 drops to Silver-73** ("keeping AGI under" that line). The engine currently
models the 400% FPL PTC cliff, the 138% Medicaid line, and IRMAA — CSR is missing entirely.

## Verified rule data (encode exactly this; do not re-research)
Sources: healthcare.gov "Saving money on health insurance — Cost-sharing reductions"
(https://www.healthcare.gov/lower-costs/save-on-out-of-pocket-costs/) and the Urban
Institute "Health Reform Beyond the Basics" CSR FAQ (rev. July 2026), Table 1:
- income up to **150% FPL**: CSR silver = **94% AV**
- **151–200% FPL**: **87% AV** ("gold-level")
- **201–250% FPL**: **73% AV**
- **above 250% FPL**: standard silver **70% AV, no CSR** (premium tax credit still runs to 400%)
- CSR requires PTC eligibility AND buying a marketplace silver plan.
- CSR is NOT reconciled at tax filing (unlike the PTC) — it is an out-of-pocket phenomenon,
  not a tax phenomenon.

**Do NOT encode out-of-pocket maximum dollar figures.** They vary by source/year/plan and
the engine models no medical spending. Encode tier boundaries + AV labels only.

## Scope

### 1. Rules — `rules/2026.yaml` (the only rules-year file)
Add a `cost_sharing_reduction_tiers` key in the existing `aca:` section, following the
existing RuleEntry shape (`value` + `source:` + `verified:` + `note`). `value` = ordered list:
- `{max_fpl_pct: 1.50, av_pct: 0.94}`
- `{max_fpl_pct: 2.00, av_pct: 0.87}`
- `{max_fpl_pct: 2.50, av_pct: 0.73}`

`note` must state: above 2.50 = standard silver 70% AV with no CSR; CSR requires PTC
eligibility and a marketplace silver purchase; OOP maxima deliberately not encoded (the
engine models no medical spend); sources = healthcare.gov + Urban Institute FAQ rev.
July 2026; `verified: 2026-12-05`. Extend the rules schema/loader accordingly.
**Never hard-code these percentages in Python** (CLAUDE.md: tax law is data).

### 2. Engine — `engine/planner_engine/cliffs/`
- Extend `CliffKind` (`common.py`) with `"aca_silver"`.
- New CSR headroom computation (a small `csr.py` module or a function in `aca.py` — your
  call; follow existing module patterns). Given the ACA MAGI, household size, and the FPL
  from the **same `poverty_line()` and same guideline table the ACA cliff module uses**,
  return a `Headroom` for the NEXT CSR boundary at or above current MAGI:
  - MAGI ≤ 150% FPL → threshold `whole_dollars(1.50 × FPL)`, label
    `"ACA Silver: 94%→87% AV at 150% FPL"`
  - ≤ 200% → threshold `whole_dollars(2.00 × FPL)`, label
    `"ACA Silver: 87%→73% AV at 200% FPL"` ← the user's key line; must be exact
  - ≤ 250% → threshold `whole_dollars(2.50 × FPL)`, label
    `"ACA Silver: 73%→none at 250% FPL"`
  - \> 250% → CSR already gone: threshold `whole_dollars(2.50 × FPL)`, headroom None,
    `over_by = MAGI − threshold` (mirror how the ACA room reports over_by past 400%)
  - Use the existing `headroom()` helper in `common.py` so `near`/margin semantics match.
  - Labels follow existing convention: no dollar figures in the label (the threshold field
    carries the dollars).
- Gating in `evaluate_cliffs` (`year.py`): add the CSR room **exactly when `aca is not
  None`** (household has marketplace-enrolled members who are not Medicaid-eligible) —
  same gate as the ACA headroom room. For MAGI below the 100% lower bound, handle
  consistently with the ACA module's existing status semantics and document the choice in
  a trace note.
- `cliff_cost` MUST stay `aca_cliff_loss + irmaa_surcharge` — CSR adds NO dollar cost.
  Tax math, withdrawals, and every existing output must be bit-identical; the only new
  outputs are the extra headroom room, its `headroom_aca_silver` trace line, and the
  threshold/waterfall entries.
- Add a trace entry citing the rule key + source (show-the-math).
- Grep for exhaustive matches on the cliff-kind union (Python `Literal`, TS `Record`
  types, any switch) and update every site.

### 3. Projection plumbing (near-automatic — verify, don't rewrite)
- `projection/run.py::_thresholds` already emits one `ThresholdLine` per headroom room →
  the Silver line should appear on the cliff chart automatically. Verify.
- `projection/outlook.py` income_waterfall maps headroom rooms → `NearbyThreshold` with
  measure `f"{cliff.upper() if cliff != 'medicaid' else 'Medicaid'} MAGI"` → would render
  `"ACA_SILVER MAGI"`. Make it read `"ACA Silver MAGI"` without breaking existing measures.

### 4. UI — `web/src/`
- `api.ts` (~line 585): add `"aca_silver"` to the `Headroom.cliff` union.
- `YearTable.tsx` (~line 47): add `aca_silver: "ACA Silver"` to `CLIFF_NAMES`. The dynamic
  `Headroom.label` carries tier detail; near-cliff warnings and the health-coverage table
  should pick it up automatically — verify.
- `CliffChart.tsx` needs no change if thresholds flow through — verify.

### 5. Tests
- Engine unit tests: exact boundary dollars with the 2025 guideline table —
  HH1 ($15,650): 150% = $23,475, 200% = $31,300, 250% = $39,125.
  HH2 ($21,150): $31,725 / $42,300 / $52,875. Also: over_by past 250%, gating (no room
  when `aca is None`), `near` flag within margin.
- Update existing cliff tests that assert exact headroom tuples for marketplace-enrolled
  years to include the new room. Tax/withdrawal/cliff_cost numbers must not change.
- Vitest: `CLIFF_NAMES` completeness (the Record type enforces it), nearCliffs rendering
  with `aca_silver`.

## Acceptance criteria
- `make check` passes (whatever the Makefile runs: tsc, ruff, mypy --strict, pytest, vitest).
- A plan with NO ACA months produces byte-identical projections (no new room anywhere).
- A plan with ACA-enrolled years near the 87% tier (e.g. MAGI ≈ $40k, household of 2)
  shows the headroom room "ACA Silver: 87%→73% AV at 200% FPL" with threshold $42,300 and
  a chart threshold line.
- No OOP dollar figures anywhere. No network calls. Engine stays pure.

## Out of scope
- Medical out-of-pocket spend modelling; employer-offer affordability cliff; recommend-
  engine integration; any change to existing ACA/Medicaid/IRMAA behaviour; saved plan data
  or DB schema changes.

## Process rules
- **Do NOT commit or push. Leave all changes in the working tree.** Hermes reviews the
  diff and takes UI screenshots; the user gates the commit.
- Do not start a server (no uvicorn / `make run`) — Hermes handles screenshots.
- Never `git stash`. Do not delete or modify plan data.
- Follow CLAUDE.md: tax law is data; every rule value carries `source:` + `verified:`;
  engine is pure; show the math.
- Finish with a short report: files changed, tests added/updated, `make check` result,
  any deviation from this brief and why.