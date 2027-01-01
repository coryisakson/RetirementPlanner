# User guide

What every page, tab and panel does, in the order you meet them. For installing, see the [README](../README.md); for the rules behind leftover cash see [LEFTOVER_INCOME.md](LEFTOVER_INCOME.md); for known limits see [KNOWN_GAPS.md](KNOWN_GAPS.md).

Everything is typed in by hand and saved on the server. Results are planning estimates, not
personalised financial or tax advice.

## First 5 minutes

1. **Create a plan.** On the first-run Plans page choose *Create your first plan (guided)* (the main
   button; about 5 minutes), *Explore with a sample household* (instant) or *Import a plan file (JSON)*.
   Once you have plans, *New plan (guided)* sits beside the *All plans* heading, and the sample and
   import options are under *Other ways to start*; *Continue* on the "Pick up where you left off"
   card reopens your most recently saved plan. In the
   guided wizard your answers stay in this browser until you finish, then the plan is saved on your
   server; returns, inflation, spending and your personal details start from sample values to replace, and
   accounts and spouse start empty.
2. **See your results.** The projection runs automatically when the plan opens — the year-by-year
   table, charts and cliff warnings fill in. Edit an input and it re-runs.
3. **Read the headline.** The overview header shows net to heirs, ending balance, lifetime tax and
   whether the plan is funded. A shortfall headline says *when* the shortfall starts.
4. **Make it yours.** Replace the sample values and add your household: names and birth dates,
   accounts, spending. Everything is editable; *Save version* keeps an immutable snapshot you can
   compare and restore.
5. **Next steps.** Each of these is covered further down: *Compare plans and versions* (see **Pages**
   below), the *Monte Carlo* tab, the *Roth conversions and optimizer* tab, and
   **Recommendations**.

**Pages.**
- **Plans** (home): create, open, rename, archive, import and export plans. Each row shows *Open*
  and a *More* menu holding Rename, Archive, Duplicate, Export and Delete (Delete still asks
  first); the menu closes after you pick an action, or press Esc. *New plan from
  sample* starts from the sample household (an MFJ couple in McCall, Idaho); the guided wizard
  opens a single filer with the sample's assumptions, which you replace as you go.
- **Location profiles**: the library of places (seeded: McCall, Sulmona, Stuttgart). Edit or add a
  profile from scratch: local tax by income type, special regime, treaty credits, asset taxes,
  health cost, living costs, inheritance tax, FX. Unverified values are flagged on each profile.
- **Compare plans and versions**: saved versions of any plans side by side (lifetime tax, income-cliff effect, net
  worth, value to heirs, shortfall years, Monte Carlo success rate) with an overall winner by
  weights; CSV/JSON export.
- **Claim at 62 and reinvest** (plan checkbox): everyone claims at 62 and the net benefit is invested in its own ring-fenced account. Full rules, limits and the comparison are in [SOCIAL_SECURITY_EARLY_CLAIM.md](SOCIAL_SECURITY_EARLY_CLAIM.md).
- **A plan** (one long page, top to bottom):
  - *Inputs*: household, accounts (with 401(k) Roth split and plan-feature checkboxes), income,
    Social Security (a plan-level "Never claim Social Security" checkbox models retirement with
    no benefits for anyone, survivors included; your PIAs and claim ages stay saved; a partial
    benefit haircut is not built; a second checkbox, "Claim as early as possible (Age 62) and
    invest 100% into brokerage/investment account", claims everyone with a PIA at 62 and invests
    the net benefit, see the early-claim comparison below), health coverage, mortgage and home, other owned properties (each
    taxed at its own location's property-tax rate, no homeowner exemption, even while you live
    abroad; the tax counts toward next year's SALT deduction when the property is in a US
    profile, and a property in the same place as the home gets a possible-duplicate note; an
    *Assessed / market value (%)* field on each property and on the home sets the tax base
    (counties tax assessed value; the home's exemption is taken on the assessed value); owned
    properties pass to the heirs at market value, see Inheritance; the sale of the home or a
    property and rental income are modelled, see Property sale and Rental income), location timeline,
    *state of domicile* (Idaho keeps taxing its residents on all income while you live abroad; no
    credit for German tax; blank if non-residency is established), estate and
    heirs, strategy settings. *Save version* stores an immutable snapshot; unsaved edits are a
    server-side draft. *Version history* reopens, compares (field-level diff) and restores versions.
  - *Health costs* (Health tab): *Out-of-pocket medical* is entered one way at a time, as one
    household amount or by person and phase (the grid). Then *Other premiums* (employer share,
    retiree or COBRA, Medigap or Part D) for premiums the planner does not calculate; it already
    charges the ACA premium less the credit, Medicare Part B and IRMAA with the tax. A blank box
    counts as 0. "Fill blank cells from a location estimate" fills blanks from a place's sourced
    estimate when it has one. Yearly spending does not include any of this. Rules and simplifications are in
    [HEALTH_COSTS.md](HEALTH_COSTS.md). Plans saved before this showed a one-time notice: remove
    premiums you had put in yearly spending.
  - *HSA medical spending while working*: an optional per-HSA cap on what the HSA pays toward medical expenses while its owner works, so the rest stays invested. Rules and simplifications are in [HSA_MEDICAL_WHILE_WORKING.md](HSA_MEDICAL_WHILE_WORKING.md).
  - *Run projection*: the year-by-year table (every number expands to its formula and rule values),
    balance, cliff, conversion and Social Security charts, near-cliff warnings, inheritance.
  - *Strategy results*: income waterfall, RMD tax threshold, the tax-minimizing search.
  - *Compare strategies*, *Compare locations* (timelines) and the *Lever analysis*. The strategy
    compare endpoint (`POST /api/strategies/compare`) takes optional per-side law overrides
    (`law_a`, `law_b`): only an override's non-`null` fields are merged onto the scenario's law, so
    an override can turn a flag on but a `null` never switches a base flag off. Each cliff
    headroom row carries `target_fpl_pct` (the ACA cap as a percent of FPL, set on `aca_target`
    rows only).
  - *Monte Carlo*: the spending strategy (4% rule, guardrails, buckets, VPW, ...) and market model
    (lognormal Monte Carlo, bootstrap, historical replay, stress tests), with a seed.
  - *Roth conversion optimizer*: a per-year schedule under constraints (bracket, IRMAA tier, ACA
    cliff, Medicaid line); *Apply* saves a new version.
  - *Recommendations* (step 12b): a working-years recommendation and a retirement recommendation for
    each location in the timeline (see below).

**Page layout.** A plan page has a fixed overview header at the very top (net to heirs, ending
balance and lifetime income tax (federal + state, nominal; the federal part is in its tooltip) flush left, the funded state or shortfall years centered in the
space between, and an issues button, a Calculating/Updated/Error chip and Saved/Unsaved changes
flush right; it reads the page's live projection and stays on one line). The issues button opens
the **Issues** fly-out: a right-side, non-modal panel listing every problem in plain words, under
"Fix these first" (server validation errors, one row per field, and fields the browser rejects,
each with a *Go to field* link that opens the right tab or the Budget and Market panel and focuses
the field) and "Heads up" (the projection's warnings, with a severity). The button's number is the
number of rows. Esc or *Close* returns focus to the button. The input tabs carry no error badges. Below it a left sidebar lists the INPUTS tabs (*Review your inputs* first, then Household to
Estate) and the results in three groups: RESULTS (Overview, Year by year, Taxes and cliffs,
Withdrawals, Heirs), EXPLORE (Compare, Market risk) and IMPROVE (Ideas, Roth conversions); short
labels, with the full names as the tooltips, panel headings and accessible names. *Version
history* is the toolbar's *History* button, next to *Save*. One panel is shown at a time: picking
an INPUTS item shows that input tab, picking a results item shows that result, and *Run
projection* switches to the results. Old links still work: `?out=summary` opens *Review your
inputs*, and `?out=history` opens the version history. The strategy bar stays above both, with the
**Budget and Market** panel directly under it on every page. The panel is where
spending and assumptions are edited (yearly spending, rises with inflation, the one-off spending
items, inflation and the four fixed returns, plus their "How this works" notes; there are no
Spending or Assumptions input tabs, and the panel opens itself when one of its fields is invalid),
shows the **Yearly costs** in the same five buckets as the Overview's *Where the money goes* card
(Living, Health care, Housing, Taxes, Other, each with its ↳ sub-lines, and the total) for this
year, the first retired year and the first year everyone is 65 or over, each regrouped from that
year's result row (the collapsed summary carries the first total), links to the Health costs area, and
has -10%/+10% spending, -1/+1 point
returns and -0.5/+0.5 point inflation buttons, a *Reset to saved* button (shown only when changed)
and a "Net to heirs +$X vs saved" line. It starts collapsed to a one-line summary when the plan has
spending and assumptions, and expanded for an empty plan. Group
headings fold, the sidebar folds to an icon-width rail (hover or keyboard-focus an icon to see its name; Esc hides it), and below 900 px it becomes a drawer opened
by the header's *Menu* button. The selected tabs stay in the URL hash (`?in=...&out=...`), and the
collapsed states and the shown group are remembered in the browser. *Skip to content* is the first
tab stop.

**Phones (640 px and narrower).** Only the header stays pinned; the plan title row, the strategy
bar and the Budget and Market bar scroll away with the page, so the tab heading sits near the top.
The app name in the plan page is visually hidden (it stays the page's top heading for screen
readers); *All plans* stays in the link row. The version note, *Save as new plan* and *Export plan*
fold into one *More: note, copy, export* disclosure beside the Save button (which still shows
Saved or Save). Wide tables scroll sideways inside their frame with a shadow on the edge that has
more to see, and a table that scrolls can be reached with the keyboard (it is announced as a
region named after its table). In the new-plan wizard the introduction shows on step 1 only, the
stepper is one "Step 3 of 6: Income and Social Security" line that opens into the step list, and the
Spending note sits behind a short summary. A running Monte Carlo, optimizer or recommendations job
shows as "... running" in the header, so it is visible with *Menu* closed.

**Results of long runs.** The *Roth conversion optimizer* result starts with one sentence for the
trade, for example "lowers lifetime federal tax by $35,000 (nominal dollars), and raises net to
heirs by $40,000 (real dollars)" (the direction is in the words; tax is nominal, net to heirs
follows the real-dollars switch); the search trace (constraints, engine runs, runner-up) is under
*Search trace*, while a failed constraint check stays visible. The *Monte Carlo* result starts with
"X% of N simulated paths never ran short; the median path ends with $Y (start-year dollars)". A
path counts as never running short when its projection has no year with unmet spending. The
fixed-return projection on the Overview is a different calculation (one steady return), and the
Monte Carlo figures are results under assumptions, not forecasts. On *Market risk*, a saved version
with no market model chosen shows *Run 1,000 random paths*: that run uses random returns
(Monte Carlo) and stores the choice with the run, not in the plan. A line under the market model
says what the random paths average for stocks next to the plan's fixed return; *Use my plan's
averages* saves the plan's fixed returns and inflation as the means (volatility and correlation stay
the dataset's), and *Use the dataset's averages* goes back. Shuffled history and every historical
start year replay the dataset's own returns. When a run you started finishes,
the result heading takes focus and scrolls into view, unless you have left that tab or moved focus
elsewhere. A plan that no longer exists shows "This plan was not found. It may have been deleted."
with a link to *All plans*, without retrying.

**Repeating lists and the side drawer.** Accounts, other properties, one-time spending items, heirs
and the location timeline show as compact tables, one summary row per item (numbers right-aligned,
units in the headers, a totals row where it helps, a "!" on a row that has a problem). *Edit* opens
a side drawer (about 28 rem, full width below 900 px) holding the item's fields; edits apply live,
so the header and the projection keep updating, and there is no OK/Cancel. *Esc* or *Close* closes
it and puts focus back on the row's *Edit* button. *Add* (an account asks for its type first)
appends a new item and opens it; *Duplicate* copies a row; *Delete* removes it with a 5-second
*Undo*; accounts also have *Move up/down* (their order is kept). The timeline stays sorted by start
year. The Issues fly-out still lists a problem in an item whose drawer is closed (the row's "!" counts
once); an open item lists its own fields.

**Overview and Plan summary.** A plan opens on *Overview* (first RESULTS item): under the heading, a
short plain-language summary (two or three sentences: funded through the end year or the first
shortfall year, the net to heirs and lifetime income tax figures as the header shows them, and
the number of open input issues when there are any) with a link to *Levers*. It is built only from
the projection already on screen and describes it; it runs nothing, and lifetime income tax is
always in nominal dollars even when real dollars are on. Lifetime income tax is federal tax (with
NIIT and the 10% additional tax) plus state and local income tax, less the foreign tax credit; the
federal part is shown beneath it. Then a one-sentence
funded/shortfall banner, a larger "hero" row (net to heirs and lifetime income tax), smaller
cards grouped under *Balance*, *Cliffs* and *Timing* subheads (ending balance, ACA/IRMAA cliff
costs, Social Security, first RMD year; each with a *Details* link), one balance chart, up to three
top issues, and a "how these numbers are calculated" note. A balance that equals net to heirs is
not repeated: the net-to-heirs card says "(= ending balance)". The Projection tab follows the same
pattern: hero tiles (net to heirs, lifetime income tax, shortfall years), then *Strategy*,
*Balances* (only figures that differ), *Tax*, *Cliffs* and *Timing* groups. While the inputs are unsaved,
the first three cards show the change versus the last saved version (the saved version's result is
fetched once and cached). *Plan summary* (Inputs › *Review your inputs*, also linked under the
Overview's top issues) is a read-only, printable page of every input (the *Print*
button hides the header and sidebar); each section heading opens its input tab, and a collapsible
list at the top shows the fields changed since the saved version.

**Field help, explainers, switches and Advanced folds.** Every input has a small *?* beside its
label (the few self-explanatory ones are listed in `HELP_EXEMPT` in `web/src/help.ts`): hover it,
tab to it, or press Enter to see one or two plain sentences with units, then a *Source* link to an
official page already cited in `rules/` (opens in a new tab). *Esc* or moving away closes it. Each
input tab starts with a collapsed *How this works* note (what the plan does with the section's
inputs, a source link, and at most four simplifications). The text lives in one registry,
`web/src/help.ts` (`HELP`, `EXPLAINERS`, `HELP_SOURCES`); a test (`help.test.ts`) fails when a help
id is used but missing, registered but unused, or points at a source that is not listed, and
`FieldHelp.test.tsx` fails when an input has neither a *?* nor an exemption. Source links are stored
without the scheme (`tests/test_no_external_origins.py` bans scheme-qualified origins in `web/`);
they are click-through links, never fetched. The plan-level switches sit in the expanded Active strategy bar: *Never claim Social Security* and
*Claim at 62 and invest* (with its asset-mix field) under "Social Security", and *Reinvest surplus*
under "Surplus"; the one-line summary names them when on. *State of domicile* is on the Locations
tab. The ACA 400% cliff *law scenario* is under "Tax law assumptions" in the same bar (the summary adds "ACA cliff on/off" only when overridden). Their saved values and the either-or between the two Social Security boxes are unchanged.
Rarely edited fields are folded into
*Advanced* sections, closed by default and remembered in the browser: a taxable account's dividend
and gain yields, an account's asset mix, the Health tab's poverty-level household size, IRMAA
history, and the Locations tab's living-cost multipliers and exchange
rates. Folded fields are still validated and listed in the Issues fly-out, and the fold's
summary says when one needs attention.

**Guided new plan.** *New plan (guided)* on the Plans page opens `#/new`, a six-step wizard (About
you, Accounts, Income and Social Security, Spending, Assumptions, Review and create) that reuses
the editor's own field components. Every step can be skipped, *Skip to review* jumps to the last
one, and Back/Next/Cancel are ordinary buttons (the step list is an ordered list marked
`aria-current="step"`, and focus moves to the step heading). The draft starts from the sample with
its accounts, spouse, one-off items, properties, location timeline, mortgage and home cleared (the
sample's taxpayer, assumptions and strategy defaults are kept; the plan is named "My plan") and
lives in the browser's `sessionStorage` (`rp.wizard.draft`), so a reload keeps it and *Cancel*
clears it. Reopening a stored draft shows "Continuing your unfinished plan" with a *Start over*
button that clears it and resets to a fresh blank draft. Nothing is sent
to the server until *Create plan* on the last step; unfinished items show there as warnings with a
*Go to step* link, and a server validation error lists its paths with links to the step that owns
each. Once any account is entered a slim *Projection so far* line follows the draft. *New plan from
sample* is unchanged.

**The full flow.**
1. Create a plan (or import one), fill in the inputs, *Save version*.
2. *Run projection* and read the year table; open "show the math" on any figure you doubt.
3. If a run is blocked, the message lists the null rule or profile values it needs
   (`rules/PROVENANCE.md`, `rules/locations/PROVENANCE.md`); fill them only from an official source.
4. Try strategies and locations, run the optimizer, and compare saved versions.
5. On *Market risk*, run 1,000 random paths, or pick a market model (and the spending strategy in
   Budget and Market) and run the Monte Carlo.
6. Set the recommendation weights (or a preset), save, *Run recommendations*, read each card, then
   *Apply as new version* if you agree. Re-run after any change; earlier runs stay listed.

**Recommendations.** Each decision has a bounded candidate grid (documented in
`engine/planner_engine/recommend/candidates.py`): working years — stock/bond mix and glide path,
asset location, each 401(k)'s Roth share, after-tax (mega-backdoor) contributions where the plan's
checkboxes allow them, IRA/HSA vs brokerage savings, mortgage; retirement — spending strategy, Social
Security claiming age per person, and per location the withdrawal order and Roth conversions, plus
QCDs where giving is entered. Every candidate runs the full projection on the **same** set of return
paths (seed stored; a "fixed" market model runs the lognormal Monte Carlo), so comparisons are paired.
Scores weigh lifetime after-tax spending, success rate, spending stability, value to heirs and the
10th-percentile ending balance; dollar metrics are divided by the plan's own lifetime spending so the
weights are comparable. The search is coordinate-wise (one decision at a time in a fixed order, not a
full cross product) and runs to the end in one go (a large plan can take many minutes; it keeps
running if you leave the page, and reopening the panel picks it up). *Stop* ends it with the partial
result and a "search truncated" flag, as does the runaway limit `RECOMMEND_MAX_SECONDS` (default 3600). Each card shows the chosen setting, the reason, the runner-up, the score gap (absolute and
relative), a close-call badge when the gap is under 0.005, and the ranked candidates. Derived figures
(brokerage needed for the bridge to 59½, cliff targets per location, spending settings in the
location's currency) come from the fixed-return projection of the recommended plan.

**Assumptions and unverified values.** Tax law is data: `rules/2026.yaml` (federal, ACA, Medicaid,
IRMAA, RMD, contributions, Social Security) and `rules/locations/*.yaml` (location profiles). Every
value has a source and a verified date; anything not confirmed from an official source is `null`
with `TODO(verify)` and blocks only the runs that need it. See [rules/PROVENANCE.md](../rules/PROVENANCE.md)
and [rules/locations/PROVENANCE.md](../rules/locations/PROVENANCE.md) for what is verified, what is
user-provided and what is disputed. Future years are inflation-indexed from 2026 and marked
"projected rule". Market parameters are assumptions from the bundled JST Macrohistory dataset
([data/historical/SOURCE.md](../data/historical/SOURCE.md), CC BY-NC-SA 4.0), not forecasts.

## Number fields

You can clear a number field and type a new value; the box stays empty until you type. A field
that must have a number shows "<field> is required" if you leave it blank, and the plan cannot be
saved (or a run started) until you fill it. Results shown meanwhile do not include that field.
Optional fields (their label says "blank: ...") can be left empty.
