# Health costs and the total budget

Schema 26. Back to the [user guide](USER_GUIDE.md) or the [known gaps](KNOWN_GAPS.md).

Yearly spending is everyday living costs. Health premiums, out-of-pocket medical, mortgage,
property tax and income tax are not in it: the plan calculates or takes them from their own fields
and adds them on top. Before schema 26 the ACA, Medicare and IRMAA premiums were computed and
shown but never charged to cash, so the guidance was to put premiums into spending. They are now
charged; a plan that did that should take them out (a dismissible notice says so on plans saved
before schema 26).

## What is charged

Each year the cash need is spending + federal and local tax + the computed health premiums:

| Kind | Source | Moves with income? |
|---|---|---|
| ACA premium less the premium tax credit | the coverage period's premium (`slcsp_annual`, `premium_annual`) and Form 8962 | yes: withdrawals change MAGI, MAGI changes the credit |
| Medicare Part B standard premium | `irmaa.part_b_standard_premium_monthly` x months on Part B (CMS) | no |
| IRMAA adjustment (Part B, and Part D when selected) | lookback-year MAGI, two years back | no (lookback) |
| Employer premium share | entered, while working on employer coverage | no |
| Extra premium | entered, retired before 65 and 65 and over | no |

The ACA premium is solved in the same gross-up loop as the tax (`step_year`): withdrawals are raised
until they cover spending + tax + net premium, and every round re-evaluates the cliffs at that
round's MAGI. IRMAA uses the lookback year, so it is a constant inside the loop. Entered premiums
and out-of-pocket costs are part of `spending`; the computed ones are `cash_flow.health_premiums`.

A year whose location has its own health cost (`percent_of_income`, `fixed_annual`,
`premium_by_age`) does not charge the computed ACA / Medicare premiums: the local cost stands for
them (no double charge). Entered premiums and out-of-pocket are always charged.

## Entering costs by phase

`health.costs` holds, per person and phase (`working`, `before_65`, `age_65_plus`), a yearly
`premium_annual` and `out_of_pocket_annual` in start-year dollars, indexed like spending. A person
is in `working` while they work, else in `age_65_plus` from the calendar year of their 65th
birthday, else `before_65`. Blank (null) counts as 0 and the UI and the year row say "not entered"
(`health_not_entered`).

* While working, the premium is the employee share and is charged only while the person's coverage
  that year is employer coverage.
* Retired before 65, the premium is for coverage the planner does not compute (retiree or COBRA
  plan, dental); an ACA plan is a coverage period, not an entry here.
* 65 and over, the premium is an optional Medigap or supplement and the Part D plan premium, on top
  of the computed Part B and IRMAA. The Part D base premium is not a rule value, so it is not
  computed.
* `spending.medical_annual` stays the household's out-of-pocket fallback. In a year where anyone
  alive has an out-of-pocket entry for their phase, the entries are the household's out-of-pocket
  and `medical_annual` is not added (nothing is counted twice); otherwise `medical_annual` applies
  as before. The engine rule is unchanged.
* The HSA-while-working cap is measured against the same one figure: the sum of the working-phase
  out-of-pocket entries when anyone in the plan has one, else `medical_annual` (the plan validator
  and the Accounts form use the same rule). Simplification: the engine decides per year, the cap
  is one number, so a spouse's entry for a later phase does not change it.

## Entering out-of-pocket medical

The Health tab has one "Out-of-pocket medical" section with a two-way choice, so there is one
input at a time:

* **One amount for the household** (`spending.medical_annual`), used in every year.
* **By person and phase**: one box per person and phase (phases a person never reaches in the plan
  sit under "Show other phases"). A blank box counts as 0.

The mode is derived from the saved data, never stored: any out-of-pocket entry for a person in the
plan means by-person, otherwise household. Opening a plan changes nothing and runs nothing.

* Household to by-person writes nothing until **Apply**. The grid opens with a proposed split
  (the household amount divided by the people, in every phase each person reaches) as editable
  values. `medical_annual` keeps its value (the engine ignores it while entries exist). After one
  person dies only the survivor's amount counts, so survivor years can cost less.
* By-person to household asks first, names the dollars, clears only the out-of-pocket entries
  (premiums stay) and fills the household box with the household figure, or with the per-person
  sum when that was 0.
* A plan that has both opens by-person with a notice that the household figure is not used, and
  **Remove it** or **Use it instead** (the confirmation above). Neither runs on its own.
* Removing the spouse (filing status or the wizard's "Add a spouse" box) also drops their coverage
  and health costs, as it drops their accounts: the plan validator rejects costs or coverage for a
  person who is not in the household, so they cannot be kept hidden.
* The Plan Summary and the wizard show the matching line: the household figure, or each person's
  amount for their current phase.

"Other premiums" is a grid of the same shape for premiums the planner does not calculate.

## Location estimates

A location profile may carry `health.estimates`: per phase a `premium` and/or `out_of_pocket`, a
`currency`, an `https://` `source`, an `as_of` date and a `note`. Each grid has one
"Fill blank cells from a location estimate" control (a place list and **Fill**); it fills blank
cells only (a typed value is never replaced), converting with the plan's FX rate, asks for the rate
when it is missing, and reports the source link and date in a status line. The out-of-pocket
control is available in by-person mode. Nothing is applied silently and the
projection never reads an estimate directly. The shipped profiles carry a few rough, sourced estimates (McCall premiums; Stuttgart and Sulmona out-of-pocket). Blanks mean no reliable per-person figure was found.

## Output

Each year row has `health_premiums` (ACA gross, credit, net; Part B; IRMAA; employer; extra;
total), `out_of_pocket`, `one_off_spending`, `living_spending` and a `budget`:

    living + one-offs + inheritance tax + health premiums + out-of-pocket + housing
      + local costs                       = spending_lines
    spending_lines + income taxes         = total

`income_taxes` = federal tax + local income tax - foreign tax credit. `local_costs` = asset taxes +
local health cost. The identity `total = spending + computed premiums + local costs + income
taxes` is tested. The summary adds `lifetime_health_premiums`, `lifetime_premiums_by_kind` and
`lifetime_out_of_pocket`. The trace has `health_premiums` and `health_costs_entered` lines.

The Budget panel shows the total for this year, the first retired year (nobody working) and the
first year everyone is 65 or over, each from its result row, with the income taxes on their own
line and the grand total; the collapsed summary carries the total of the first column. The
projection, Monte Carlo, replay, optimizer and recommendations all run `project`, so they all
charge the premiums.

## Not done

* An HSA does not pay premiums. After 65 an HSA may pay Medicare premiums (Parts A, B, C, D) tax
  free but not Medigap (IRC 223(d)(2)(C); IRS Pub. 969), and not ACA or employer premiums. Doing it
  needs the Part B charge to be paid from the HSA inside the circular loop; it is left out.
* The strategy `score` is unchanged: it already counted the ACA credit and IRMAA; the premium base
  is not something a strategy chooses.
