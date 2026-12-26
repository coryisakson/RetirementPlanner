# UX: one way to enter out-of-pocket medical (Health tab)

Sally, UX. Sources read: `HealthCosts.tsx`, `ScenarioForm.tsx` (HealthFields ~L920-1000, HSA ctx ~L1320), `Wizard.tsx`, `help.ts`, `PlanSummary.tsx`, `docs/HEALTH_COSTS.md`, `run.py::_health_costs`, `models.py` (HSA validator), `imports/health/desktop_health_full.png`.

## 1. What is wrong today

1. **Two inputs for one number.** "Yearly medical expenses (today's $)" (household, `spending.medical_annual`) sits on the left. Six "yearly out-of-pocket" boxes (2 people x 3 phases) sit on the right. Both mean out-of-pocket medical. A small grey sentence explains which one wins, and it is easy to miss.
2. **The either/or rule is a trap.** If anyone has any out-of-pocket entry in a year, the household figure is ignored for that year, and blanks count as 0. Typing 3,000 for Alex while he works can silently drop the household 10,000 for the other people and phases.
3. **The label says "medical expenses"** but means out-of-pocket only. Premiums are separate.
4. **"Premium" appears in three places with different meanings:**
   - the ACA card (benchmark SLCSP, plan premium) under Health coverage;
   - "yearly premium, retired before 65", which is not ACA;
   - the calculated Part B and IRMAA.
   The "The planner calculates / You enter" text is repeated 6 times (3 phases x 2 people), and the screenshot shows the page is about 4,300px tall.
5. **The estimate buttons repeat.** Each phase block shows 2-3 "Use estimate for ..." buttons, so about 15 on the page.
6. **The tab is split in two panels with the wrong reading order.** Out-of-pocket is on the right, but the household box is on the left under the coverage cards.
7. **Latent bugs that follow from the double model:**
   - `ScenarioForm.tsx:1320` passes only `medical_annual` to the HSA field. A plan using per-person entries sees "Enter medical expenses in Health first" and a cap of 0.
   - The `models.py:580` validator adds `medical_annual` and the working entries. `run.py` uses one or the other, so the HSA ceiling can be overstated.

## 2. Design: one section, one amount at a time

The user sees one "Out-of-pocket medical" section with a two-way choice. The two modes are the same data model the engine already has, so there is **no engine change and no result change**.

```
Health tab (single column; two columns >= 1100px, coverage left, costs right)

1. Health coverage            (unchanged: who is on what, when; ACA benchmark + plan premium live here)
2. Out-of-pocket medical      <- replaces both the household box and the 6 boxes
3. Other premiums             (premiums the planner does not calculate)
4. Advanced: FPL size, IRMAA history
```

### 2.1 Section "Out-of-pocket medical"

Intro (always visible, 1 line): *Deductibles, copays, prescriptions, dental and vision. Not premiums. Today's dollars, rising with spending.*

Segmented control (radio group):

- **One amount for the household** (default for new plans)
- **By person and phase**

**Household mode** shows one money field.
- Label: `Household out-of-pocket medical per year (today's $)`
- Help: *One yearly amount for everyone, used in every year. Choose "By person and phase" if it changes when someone retires or turns 65, or if you want a spouse's costs separate.*
- Same field and data as today (`spending.medical_annual`).

**By-person mode** shows a compact grid. Phases are rows. People are column groups. Only the out-of-pocket column is in this grid.

```
                       Alex          Sam
While working         [ 1,500 ]    [      ]
Retired before 65     [ 4,000 ]    [      ]
65 and over           [ 6,000 ]    [      ]
Household total today:  $X   (updates live)
```

- Cell label (visible label on phones, `aria-label` on desktop): `Alex, while working: out-of-pocket per year (today's $)`.
- A blank cell shows the placeholder `0`, not "not entered ..." prose.
- The line under the grid reads: *Blank counts as 0. A person with no amount adds nothing in that phase.*
- With one person, the grid has one column group and no person heading.
- Phases a person never reaches in the plan (for example "While working" for someone already retired) are collapsed under "Show other phases". They are not removed.
- **One estimate control** sits under the grid, not per cell: `Fill blank cells from a location estimate: [location v] [Fill]`.
  - It lists only locations that have estimates, and fills blank cells only.
  - It reports `Filled N blanks from <place> (source, as of ...)` in a `role="status"` line, with the source link.
  - It never overwrites a typed value, and it still asks for an FX rate when one is missing.
  - The same control fills premiums in section 3.

### 2.2 Switching modes (this is where no value is lost)

| From -> to | Behaviour |
|---|---|
| Household -> by person | Nothing is saved yet. The grid opens **pre-filled** with a proposed split, shown as ordinary editable values: household amount / people alive in that phase, repeated in every phase. A banner says *"Proposed from your household figure of $10,000. Review, then Apply."* **Apply** writes the entries. **Cancel** stays in household mode. The household value is **kept** in `medical_annual` but is ignored by the engine (the existing rule). |
| By person -> household | Confirm dialog: *"Per-person amounts ($Y a year today) will be removed and the household amount of $X used for every year."* The field is pre-filled with the current household figure, or with the sum of per-person amounts if the household figure is 0. **Switch** clears `health.costs[*].out_of_pocket_annual` only (premiums stay). **Cancel** changes nothing. |

The mode is **derived from data, not stored**: any non-null `out_of_pocket_annual` means by-person; otherwise household. No new field is needed.

Pre-fill honesty: a household amount of 10,000 split across two people gives 5,000 each while both are alive. After one dies, the survivor's amount is 5,000, not 10,000. Households switching will see lower results in survivor years. The banner must say so in one line: *"After one of you dies, only the survivor's amount counts."* The user chooses to apply it, so nothing changes silently.

### 2.3 Section "Other premiums" (replaces the premium boxes inside the phase blocks)

Use one grid with the same shape as 2.1. Keep one 2-line note above it: *The planner already calculates ACA premiums (from Health coverage above), Medicare Part B and IRMAA. Enter only premiums it does not calculate.*

| Row label | Field label (`help` key unchanged) | Hint under the field |
|---|---|---|
| While working | `Employee share of employer premium` | Counted only in years the person is on "Employer plan". |
| Retired before 65 | `Other premium: retiree, COBRA or dental (not ACA)` | An ACA plan is entered under Health coverage, not here. |
| 65 and over | `Medigap and Part D premium` | Part B and IRMAA are calculated for you. |

- Add one read-only line per person under the "Retired before 65" row when they have an ACA period: *"ACA marketplace 2031-2033 is set under Health coverage (benchmark $11,000)"* with a link that scrolls to that card.
- A person with no coverage period and a retired-before-65 premium of 0 shows nothing extra.
- Rename the ACA fields on the coverage card so "premium" is unambiguous: `Benchmark SLCSP premium, yearly` stays; `Plan premium, yearly (blank: benchmark)` becomes `Your plan's premium, yearly (blank: use benchmark)`.

### 2.4 Legacy and conflicting data on open (no silent change)

| Plan has | Opens in | Extra UI |
|---|---|---|
| Only `medical_annual` (all old plans) | Household mode, same figure | None. Results identical. |
| Only per-person entries | By-person mode | None. |
| Both `medical_annual` > 0 **and** per-person out-of-pocket | By-person mode (matches what the engine already charges) | Inline notice: *"Your household figure of $X is not used because you entered amounts by person. [Remove it] [Use it instead]"*. "Use it instead" is the confirm dialog in 2.2. **Neither runs automatically**, so results stay the same until the user acts. |
| Premium entries only | Household mode (out-of-pocket blank) | None. |

The existing "Health premiums are now charged separately" notice stays as is.

## 3. Other places that mention out-of-pocket

- **Wizard** (`Wizard.tsx` "spending" step): renders `SpendingFields` plus `HealthCostsFields`. It gets the same section, in this order: out-of-pocket (household mode by default), then other premiums, collapsed under "Premiums the planner does not calculate (optional)". Coverage periods are not in the wizard today, so keep the link to the Health tab. Do not show the by-person grid by default in the wizard; it appears after the user chooses it.
- **HSA while working** (`ScenarioForm.tsx` ~L1320): `ctx.medical` = household amount in household mode, or the **sum of "While working" out-of-pocket entries** in by-person mode. The "Enter medical expenses in Health first" message links to the Health tab section 2. The validator (`models.py:580`) must use the same either/or rule instead of adding both. Without that, the ceiling can exceed what the engine charges.
- **Plan Summary** (`PlanSummary.tsx` L252): household mode says `Out-of-pocket medical: $X a year (household).` By-person mode says `Out-of-pocket medical today: $X a year (Alex 1,500 working, ...), by person and phase on the Health tab.` It never shows `$0` for the household figure when by-person mode is in use.
- **Spending help text** (`help.ts` L56, L482; `ScenarioForm.tsx` L1202 link): unchanged. Link target is section 2.
- **Assistant param** (`assistant/fields.py:51`, label "Yearly medical spending"): rename the label to match: `Household out-of-pocket medical per year (today's $)`.

## 4. Copy to change

| Where | Old | New |
|---|---|---|
| `health.medical` help | "Household out-of-pocket medical ... used only in years where nobody has an out-of-pocket entry" | "One yearly out-of-pocket amount for the whole household, used in every year. HSAs pay it first, tax-free; any excess comes from regular spending. It rises with spending." |
| `health.costs.out_of_pocket` | "Yearly deductibles, copays ..." | Unchanged. |
| Footer sentence in `HealthCosts.tsx` L239 (household figure explained) | present | **Delete.** The mode control replaces it. |
| Per-block "The planner calculates / You enter" paragraphs (6 copies) | present | **Delete.** Keep the single 2-line note in 2.3. The phase meaning goes into the row hints. |

## 5. Acceptance criteria

1. The Health tab shows exactly one out-of-pocket input at a time (the household field **or** the grid). The household field and the grid are never visible together.
2. A plan saved with only `medical_annual` opens in household mode, and the projection is byte-identical to before. Same for a plan with only per-person entries. Add a regression test for each.
3. Opening a plan that has both shows the conflict notice, and nothing is changed until the user clicks. Add a test: the projection after open equals the projection before.
4. Household -> by-person does not write anything until Apply. After Apply, per-person amounts equal the proposed split and `medical_annual` keeps its old value. Cancel leaves the plan untouched. The survivor note is visible.
5. By-person -> household asks for confirmation naming the dollar amount, clears only `out_of_pocket_annual` (premiums survive), and pre-fills the household field as described in 2.2.
6. No screen has more than one "Use estimate" control per person-and-section. It fills blank cells only, never replaces typed values, and keeps the source link, date and FX-missing message.
7. Labels are as in 2.1 and 2.3. The strings "planner calculates / You enter" appear at most once per section. The Health tab at 1265px wide is under 2,000px tall for a two-person plan.
8. Spouse: with no spouse there is no second column group or heading. Adding a spouse in Household adds the column (empty). Removing the spouse keeps their stored entries but hides them; a note on the Summary says the entries are ignored (the engine only reads alive people).
9. HSA-while-working shows the correct "medical entered" figure and cap in both modes. The validator uses the same either/or rule. Tests cover household, by-person, both-present, and an over-cap value.
10. Plan Summary and the Wizard show the mode-appropriate line from section 3.
11. Accessibility: the segmented control is a `radiogroup`. Every grid cell has a programmatic label as in 2.1. The fill status is `role="status"`. On phones (<= 600px) the grid becomes one card per person with the phases stacked, with no horizontal scroll.
12. Existing Vitest suites (`PlanSummary`, `Hsa`, `HsaMedical`, health cost tests) pass, except where they assert on the removed strings. Update those with the new copy in the same commit.

## 6. Out of scope

- No schema bump or migration function is needed. The data model is unchanged and the mode is derived, so `_v25_to_v26`-style no-op migrations are not required. If the PO wants the mode stored explicitly, that would be schema 27.
- No change to the engine's either/or rule (`run.py:376`). It is correct for this design.
- An HSA paying premiums after 65 remains in "Not done" in `HEALTH_COSTS.md`.
