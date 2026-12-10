# Retirement & Tax Planner

Self-hosted, single-user web app that projects a household's finances year by year and compares
strategies by their lifetime tax, cliff and estate impact. See [BRIEF.md](BRIEF.md) for the full brief
and [CLAUDE.md](CLAUDE.md) for the engineering rules.

*Results are estimates for planning, not tax advice. Check decisions with a tax professional.*

## Install

Everything runs on your own computer; nothing is sent anywhere. Pick one route.

### 1. Docker (Windows, Mac, Linux)

1. Install **Docker Desktop** (download it from docker.com) and start it.
2. Run the one-line script. It creates `~/RetirementPlanner` (Windows: `%USERPROFILE%\RetirementPlanner`),
   pulls the image, starts the app and opens your browser. Download
   `RetirementPlanner-Docker-Kit-<version>.zip` from the latest [release](../../releases/latest),
   unzip it, then:
   - Windows: double-click `install.cmd` (it runs `install.ps1` for you; if SmartScreen warns, choose
     More info, then Run anyway). Or in PowerShell: `powershell -ExecutionPolicy Bypass -File .\install.ps1`
   - Mac / Linux: `sh install.sh`
3. Open <http://127.0.0.1:8080> if it did not open by itself. The app only listens on your own
   computer, not on your network.

Update: double-click `update.cmd` (Windows) or run `sh update.sh` from the same folder. It copies `planner.db` to
`~/RetirementPlanner/backups/<date>/` (the last 3 are kept), pulls the new image, restarts and prints the
new version. Stop with `docker compose stop` in the install folder; remove it as described in
[`install/docker/UNINSTALL.md`](install/docker/UNINSTALL.md).

### 2. Windows download (no Docker)

Download `RetirementPlanner-Setup-<version>.exe` and `SHA256SUMS` from the repository's **Releases**
page and run it. It installs for your user only, no administrator rights.

- The installer is **not code-signed**, so Windows SmartScreen may say "Windows protected your PC".
  Click **More info**, then **Run anyway**. You can compare the file's SHA256 with `SHA256SUMS`
  (`Get-FileHash <file>` in PowerShell).
- Your data is in `%LOCALAPPDATA%\RetirementPlanner\data` (`planner.db`, plus `launcher.log`).
- Back up: close the app and copy `planner.db` somewhere safe. Restore: close the app and copy it back
  into that folder.
- Uninstall from Windows **Settings > Apps**. This leaves the data folder in place; delete it yourself
  if you want your plans gone.
- Status: CI builds the installer, installs it silently and runs a self-test (sample projection) on a
  Windows runner. Opening the app window by hand has not been tested interactively; if the embedded
  window (WebView2) is unavailable the app opens in your default browser instead.

### 3. Mac

Use the Docker route for now. The Docker image is also built for Apple silicon (linux/arm64);
a native Mac app is not built yet.

### 4. Updating and rollback

Full details, the release steps and what is still manual are in [docs/UPGRADES.md](docs/UPGRADES.md).

- **Docker:** run `update.sh` / `update.ps1` (it backs up `planner.db`, pulls, restarts, prints the old
  and new version, and rolls back by itself if the new version does not start within 90 seconds).
  `install.sh` / `install.ps1` can also set up a weekly automatic run. The default `stable` channel
  only moves after a version has been checked; `--channel latest` follows every build.
- **Windows:** when a newer release exists the app shows "Version X is available"; **Update now**
  downloads it, checks its SHA256, backs up your plans and installs it. Switch the check off with the
  footer checkbox or `RP_UPDATE_CHECK=0`. Without it, run the newer installer over the old one.
- **Rollback:** see "Rollback" in [docs/UPGRADES.md](docs/UPGRADES.md); backups are kept in
  `backups/` (Docker) and `data\backups\` (Windows), 3 newest.

## Install on Olares

The app ships as one image, `ghcr.io/coryisakson/retirementplanner` (linux/amd64), and an Olares
chart in [`olares/retirementplanner/`](olares/retirementplanner/).

1. **Image.** Pushing to `main` (or running the `image` workflow by hand) builds
   `docker/Dockerfile` and pushes the tags `latest` and `<git sha>` to GHCR using the built-in
   `GITHUB_TOKEN`. Olares only pulls public images, so after the first push set the GHCR package
   visibility to **public** (GitHub → Packages → retirementplanner → Package settings).
2. **Chart.** Lint and package (bump `version` in `Chart.yaml` *and* `metadata.version` in
   `OlaresManifest.yaml` together on every re-upload):
   ```sh
   olares-cli chart lint olares/retirementplanner
   olares-cli chart package olares/retirementplanner -o olares   # -> olares/retirementplanner-<version>.tgz
   ```
3. **Upload and install** on your Olares:
   ```sh
   olares-cli market upload olares/retirementplanner-<version>.tgz
   olares-cli market install retirementplanner -s upload --version <version> --watch
   ```
   The install screen asks for `APP_PASSWORD_HASH`, the argon2 hash of your login password
   (e.g. `python -c "from argon2 import PasswordHasher; print(PasswordHasher().hash('…'))"`).
   It is stored in a Kubernetes Secret, never in the chart.

What the chart sets up: one Deployment running as uid 1000, `/data` (SQLite and backups) on the
app's Olares **Data** area (`.Values.userspace.appData`), one private entrance on port 8080, and
`apiTimeout: 0` so long Monte Carlo runs are not cut off by the entrance proxy.

To pin a build instead of following `latest`, set `image.tag` in `olares/retirementplanner/values.yaml`
to a git sha.

## Run locally with Docker Compose

```sh
docker compose up --build        # http://localhost:8080
```

`compose.yaml` (repo root) builds `docker/Dockerfile`: multi-stage, non-root (uid 1000), one `/data`
volume, port 8080, with a healthcheck on `/api/health`.

## Your data: location, backup, upgrades

**Where it lives.** Everything you enter is stored in one SQLite file, `$DATA_DIR/planner.db`
(`DATA_DIR` defaults to `/data`, the container volume; `make dev` and `make run` use `./data`).
On Olares that is the app's **Data** area; with Docker Compose it is the `planner-data` volume.
SQLite runs in WAL mode, so you may also see `planner.db-wal` and `planner.db-shm` next to it.
Money is stored as exact decimal strings, never as floating point.

**Plans and versions.** Every *Save version* writes a new, immutable snapshot of the plan's inputs
(with an optional note); old versions can be opened, compared, exported or restored (restore makes
a new version, it never rewrites history). Edits you have not saved yet are kept on the server as
the plan's draft, so closing the browser does not lose them.

**Backup.** Either:
- *Export* in the UI (a whole plan with all versions, or a single version) gives a JSON file that
  *Import* reads back as a **new** plan (import never overwrites an existing one, and rejects files
  from a newer, unknown format or scenario schema version with a clear message); or
- copy the database while the app is stopped (`docker compose stop`, copy `planner.db` from the
  volume, start again). With the app running, use SQLite's online backup instead of a plain copy:
  `sqlite3 /data/planner.db ".backup /data/planner-backup.db"`.

**Upgrades.** On every start the container runs the Alembic migrations
(`python -m planner_api.db.migrate`, then the app checks again on startup) to bring the database to
the current schema. Migrations are idempotent, only ever add or reshape, and never drop your data.
Saved scenario JSON carries a `schema_version`; older versions are upgraded when read, while the
stored rows stay exactly as saved. Take an export or a DB copy before a major upgrade anyway.

## Using the app

Everything is typed in by hand and saved on the server. Results are planning estimates, not
personalised financial or tax advice.

**Pages.**
- **Plans** (home): create, open, rename, archive, import and export plans. A new plan starts from
  the sample household (an MFJ couple in McCall, Idaho).
- **Location profiles**: the library of places (seeded: McCall, Sulmona, Stuttgart). Edit or add a
  profile from scratch: local tax by income type, special regime, treaty credits, asset taxes,
  health cost, living costs, inheritance tax, FX. Unverified values are flagged on each profile.
- **Compare scenarios**: saved versions of any plans side by side (lifetime tax, cliff costs, net
  worth, value to heirs, shortfall years, Monte Carlo success rate) with an overall winner by
  weights; CSV/JSON export.
- **Claim at 62 and reinvest** (plan checkbox `ss_claim_early_reinvest`, schema 16, exclusive with
  never-claim; no brokerage or cash account needed): everyone with a PIA
  is projected as claiming at 62y0m (the saved claim ages are kept and shown locked in the form;
  a benefit already being received is unchanged). The benefit is taxed as usual but not spent. The
  amount invested each year is the benefit paid (after the earnings test) minus the tax it causes:
  the year's federal and local income tax with the benefit in income, minus the same year's taxes
  with it left out (same other income and withdrawals). That net is deposited at year end in its
  **own taxable account**, `ss-reinvest` ("Social Security reinvestment"), which the projection adds
  (the saved plan does not change; the account shows in the balances and year table). Basis rises
  by the deposit; growth, yields and tax drag are those of a taxable account. **Ring-fence:** every
  withdrawal policy (baseline, pre-tax first, proportional, bracket fill, ACA cap fill) draws it
  after every other account, penalized pre-tax and Roth money included, and only for what they
  cannot cover (the last resort); it is never a bracket-fill, gain-harvest or Roth-conversion
  source, and surplus cash never goes into it. A last-resort sale realizes gain or loss on the
  average-cost basis like any taxable account. It is part of the gross estate and gets the normal
  step-up at death. Without the ring-fence the default order (taxable first) sold the whole
  balance every year once the household's own brokerage was gone, so the money never compounded.
  **Asset mix** (`ss_reinvest_asset_mix`, schema 17, form field shown while the box is ticked): blank
  mirrors the plan's first taxable account (its mix and its yields), or 60% stocks / 40% bonds if
  the plan has none; otherwise stocks % with the rest in bonds. The spending need is met from the
  other accounts by the normal withdrawal order.
  The year's trace has an `ss_reinvest` step: gross benefit, earnings-test withheld, tax caused,
  net reinvested. The **earnings test** applies only while this is on: under full retirement age
  $1 is withheld per $2 of wages over the annual exempt amount; in the year FRA is reached $1 per
  $3 over the higher amount, counting wages before the FRA month (the year's wages prorated by the
  months before it). Amounts come from `rules/<year>.yaml` (`social_security.earnings_test_exempt`).
  The Strategies output has a **comparison** against the baseline (the plan's own claim ages, the
  benefit spent): total portfolio at your age 75, 85 and 95 (n/a past the plan's end), year by
  year, lifetime federal tax and shortfall years, and "of which reinvested Social Security" (the
  `ss-reinvest` balance at 75/85/95, inside the totals). The **breakeven age** is the first age at which
  claiming at 62 and reinvesting is at or ahead of the baseline, counted from the first year the two
  plans differ; the age at which the baseline overtakes it is shown beside it.
  Limits: withheld benefits are lost (the recalculation at FRA that credits them is not modelled,
  so the early claim is conservative); the deposit lands at year end, so it earns no growth in
  the year it is paid; spousal and family-maximum benefits are not modelled; a survivor's own-benefit
  withholding is taken off the survivor benefit they receive; no stored-version variant of
  the comparison.
  While the setting is on, claiming is locked to 62, so every claim-age tool is not applicable
  with the reason "claim age is locked to 62 by the early-claim setting" (as with never-claim):
  the claiming-age lever, the claiming comparison and cumulative series (no rows), the
  recommender's Social Security candidates, and the Roth optimizer (`optimize_claiming` is
  ignored and the reason is shown). The comparison chart plots three series: the two totals and a
  dashed "of which reinvested Social Security" line (the `ss-reinvest` balance, 0 when absent).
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
  - *HSA medical spending while working*: an HSA's contribution plan has an optional *Yearly
    medical spend from this HSA while working* (`hsa_medical_while_working`, today's dollars, at
    most the household's yearly medical expenses from the Health tab, summed over all HSAs).
    Empty keeps the default: every HSA pays the household's medical expenses first, tax-free.
    With a value (0 allowed) the HSA pays at most that much of each year's medical expenses while
    its owner works; the rest is paid from income and regular funding, so the balance stays
    invested (the form shows "Leave $X invested, pay medical from income"). The cap is indexed
    with the spending index like the medical expenses (when spending is indexed). In the owner's
    retirement year it is cut pro rata: cap = medical - (medical - cap) x share of the year
    worked, so a year worked in full gets the cap and a year not worked gets none; after that the
    HSA pays medical expenses as before. Simplification: "while working" follows the owner's
    work years (wages and retirement date, the same share the contributions use), not the
    contribution's own end year or its *while working* setting. Several HSAs each pay up to
    their own cap in account order; an HSA without a cap pays what is left. The run's trace
    shows the medical total, what the HSA paid and what came from income ("plan input").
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
balance and lifetime federal tax flush left, the funded state or shortfall years centered in the
space between, and an issues button, a Calculating/Updated/Error chip and Saved/Unsaved changes
flush right; it reads the page's live projection and stays on one line). The issues button opens
the **Issues** fly-out: a right-side, non-modal panel listing every problem in plain words, under
"Fix these first" (server validation errors, one row per field, and fields the browser rejects,
each with a *Go to field* link that opens the right tab or the Budget and Market panel and focuses
the field) and "Heads up" (the projection's warnings, with a severity). The button's number is the
number of rows. Esc or *Close* returns focus to the button. The input tabs carry no error badges. Below it a left sidebar lists the INPUTS tabs and the RESULTS tabs (short
labels; the full names are the tooltips, panel headings and accessible names). One group's panel
is shown at a time: picking an INPUTS item shows that input tab, picking a RESULTS item shows that
result, and *Run projection* switches to the results. The strategy bar stays above both, with the
**Budget and Market** panel directly under it on every page. The panel is where
spending and assumptions are edited (yearly spending, rises with inflation, the one-off spending
items, inflation and the four fixed returns, plus their "How this works" notes; there are no
Spending or Assumptions input tabs, and the panel opens itself when one of its fields is invalid),
has -10%/+10% spending, -1/+1 point
returns and -0.5/+0.5 point inflation buttons, a *Reset to saved* button (shown only when changed)
and a "Net to heirs +$X vs saved" line. It starts collapsed to a one-line summary when the plan has
spending and assumptions, and expanded for an empty plan. Group
headings fold, the sidebar folds to an icon-width rail, and below 900 px it becomes a drawer opened
by the header's *Menu* button. The selected tabs stay in the URL hash (`?in=...&out=...`), and the
collapsed states and the shown group are remembered in the browser. *Skip to content* is the first
tab stop.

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

**Overview and Plan summary.** A plan opens on *Overview* (first RESULTS item): a one-sentence
funded/shortfall banner, cards for net to heirs, ending balance, lifetime federal tax, ACA/IRMAA
cliff costs, Social Security and the first RMD year (each with a *Details* link), one balance chart,
up to three top issues, and a "how these numbers are calculated" note. While the inputs are unsaved,
the first three cards show the change versus the last saved version (the saved version's result is
fetched once and cached). *Plan summary* is a read-only, printable page of every input (the *Print*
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
sample's taxpayer, assumptions and strategy defaults are kept) and lives in the browser's
`sessionStorage` (`rp.wizard.draft`), so a reload keeps it and *Cancel* clears it. Nothing is sent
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
5. Pick a market model and spending strategy and run the Monte Carlo.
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
full cross product) and stops at `RECOMMEND_MAX_SECONDS` (default 300) with a "search truncated"
flag. Each card shows the chosen setting, the reason, the runner-up, the score gap (absolute and
relative), a close-call badge when the gap is under 0.005, and the ranked candidates. Derived figures
(brokerage needed for the bridge to 59½, cliff targets per location, spending settings in the
location's currency) come from the fixed-return projection of the recommended plan.

**Assumptions and unverified values.** Tax law is data: `rules/2026.yaml` (federal, ACA, Medicaid,
IRMAA, RMD, contributions, Social Security) and `rules/locations/*.yaml` (location profiles). Every
value has a source and a verified date; anything not confirmed from an official source is `null`
with `TODO(verify)` and blocks only the runs that need it. See [rules/PROVENANCE.md](rules/PROVENANCE.md)
and [rules/locations/PROVENANCE.md](rules/locations/PROVENANCE.md) for what is verified, what is
user-provided and what is disputed. Future years are inflation-indexed from 2026 and marked
"projected rule". Market parameters are assumptions from the bundled JST Macrohistory dataset
([data/historical/SOURCE.md](data/historical/SOURCE.md), CC BY-NC-SA 4.0), not forecasts.

## Leftover income: spent unless you say otherwise

Nothing is invested implicitly. Every deposit into an account comes from a field you filled in, and
every one is reported (projection columns "Leftover spent", "Surplus spent" and "Reinvested", the
trace, and the summary totals `lifetime_leftover_spent`, `lifetime_surplus_spent` and
`lifetime_reinvested`).

- **While someone works**, the income left after tax, contributions and planned spending is
  *spent* and shown as extra spending ("Leftover spent"). The entered spending is a floor: when
  income after tax and contributions is below it, withdrawals cover the gap. To invest more, enter a
  yearly contribution on an account.
- **When nobody works**, a surplus (RMD, pension or bracket-fill cash above spending and tax) is
  spent ("Surplus spent") unless the plan setting **Reinvest surplus** is on, which deposits it in
  the brokerage (taxable) or cash account you pick.
- **Property and home sales**: the net proceeds are spendable cash in the sale year unless the sale
  names an account under **Reinvest proceeds in** (brokerage or cash only), optionally a share of
  the proceeds.
- **Social Security**: reinvested only with "Claim at 62 and invest" ticked.
- **Roth conversions**: **Pay the conversion tax from** the working-year leftover (default: while
  someone works, this year's leftover pays the tax first and withdrawals cover only what is
  short) or from withdrawals (choose it for years with no leftover). Years nobody works always
  use withdrawals.

### Worked example (the acceptance test, `tests/test_acceptance_leftover.py`)

One person working, a 100,000 brokerage balance (say inherited), planned spending 50,000, no
contributions, 2026 federal rules, single filer.

| Case | Wages | What happens |
| --- | --- | --- |
| A | 40,000 | Income after tax is below the budget: the brokerage pays the gap each year (about 10,000, tax included). Nothing is deposited or spent beyond the plan. |
| B | 60,000 | Income after tax (54,977 in year one) exceeds the budget: the leftover (4,977) is spent as "Leftover spent", nothing is deposited, and the brokerage only compounds from its own 100,000 start (at 5%: 105,000, 110,250, ...). |
| C | 60,000 and a 4,000 yearly brokerage contribution | The brokerage gains exactly 4,000 a year (a contribution; "Reinvested" counts only surplus, sale proceeds and Social Security) and the leftover spent falls by the same 4,000. |

(C uses 4,000 rather than 5,000 because the leftover at 60,000 of wages is about 4,977; a larger
contribution would be partly paid by withdrawals.)

### Implicit money movements (audit)

Read from `engine/planner_engine/step.py` (`step_year`, "7. end balances") and
`projection/run.py`. Each place the engine moves money into an account without it being a yearly
contribution, and what controls it now:

1. **Surplus after retirement** (`surplus_account_id`): spent and reported by default; deposited
   only with *Reinvest surplus* (plan switch, target taxable/cash). Working years never deposit.
2. **Property and home sale proceeds** (`sale_proceeds_to`, `sale_reinvest_pct`): spent by default;
   deposited only when the sale names an account (taxable/cash, validated). Previously defaulted to
   the first taxable account.
3. **Roth-conversion tax**: paid by the working-year leftover by default (`tax_paid_from: "leftover"`, schema 23);
   `"withdrawals"` (Strategy, "Pay the conversion tax from") draws extra withdrawals instead. Years
   nobody works always use withdrawals. The conversion amount
   itself is a visible strategy setting.
4. **Social Security reinvestment**: only with the "Claim at 62 and invest" switch; the net benefit
   goes to its own ring-fenced account and is reported under "Reinvested" (source Social Security).
5. **Bracket fill "past the need"** (`fill_beyond_need`): the excess pre-tax draw is deposited in the
   first brokerage account. This is the one deposit that stays tied to its own checkbox (its label
   now says where the extra goes) and is reported as a surplus reinvestment.

Not money movements without a field: employer match and every contribution are explicit fields;
gain harvesting only raises basis (no cash); contributions larger than the leftover are funded by
withdrawals and stated in their help text. Existing plans are migrated (schema 22): results change
by design because surplus and sale proceeds that used to be deposited are now spent.

## Adding a place

A location profile is one place you might live: its local income tax, property tax, health cost,
living cost and inheritance tax (US federal tax is always computed on top). Make one **per country**,
**per US state**, or **per city only when the city levies its own income tax or its costs are quite
different**. Open *Location profiles*, then either copy a built-in, start from blank, or use
**Add a place with an AI chat**:

1. Enter the place (e.g. "Boise, Idaho"), the level, country, region and currency.
2. *Copy the prompt* (or show it and copy by hand) and paste it into any AI chat. The prompt is
   self-contained: the task, the rules, the compact schema, a worked example and your place. *Download
   the JSON schema* gives the full described schema (also checked in as
   `docs/location-profile.schema.json`; regenerate it with `scripts/export_location_schema.py` after
   a model change, a test fails when it drifts).
3. Paste the AI's reply (prose and code fences are fine) and press *Check reply*. Nothing is saved.
4. Read the report: **Fixed for you** (each repair with its JSON path), **Still unknown** (values that
   block only the runs that need them) and **Problems to fix** (the reply cannot be used until fixed).
   *Review and create* opens the editor with the repaired profile; you save it from there.

**Safe defaults.** The prompt tells the AI never to invent a number: anything it does not know is
`{"value": null, "todo": "TODO(verify) ..."}`; optional blocks it cannot resolve (`local_tax`,
`special_regime`, `inheritance`) are null; `asset_taxes` and `living_cost` keep their defaults; a US
place uses `us_cliffs` health, a place abroad an honest unknown (`fixed_annual` with a null amount).
The check repairs a reply the same way when the AI does not: a missing `medicaid_expansion`, a value
without a source, an out-of-range or mistyped value (replaced by the null leaf), unknown keys
(dropped), an unreadable optional block (set to none or its default), and an id that is not a slug or
is already used (a numeric suffix is added).

**What unverified means.** Every value from an AI chat carries the source "Provided by AI chat
(unverified): ..." and is never stored as verified, even if the AI claims it (a `verified: true` is
reset). The model stores a date with a set value, so the date the reply was checked is stored as the
date *entered*; the source text is what says it was not checked. Replace the source with the official
page once you have read it. A null value stops only the runs that need it.

## Known gaps

Open items collected from steps 2-12. None of them is silently assumed; each is flagged in the
trace, blocked by a null, or listed here.

- **Rules (null or to re-check):** the RMD applicable age for owners born in 1959 (final regs
  reserve it); the 2026 SALT limit; the SEPP fixed-annuitization mortality table; the Tax Table uses
  the 2025 layout until the 2026 Pub. 1040 is out; FEIE housing limits hold only the German rows.
- **Tax core not modelled:** the OBBBA IRC 68 itemized limit (flagged only), capital loss carryover,
  the dependent standard deduction, Form 8606 nondeductible IRA basis, Roth IRA income and IRA
  deduction phase-outs, the Joint and Last Survivor table, the April-1 first-RMD delay and the
  missed-RMD excise, SEPP recapture interest, the SS earnings test and family maximum.
- **Cliffs:** cliff costs are reported, not charged to spending; IRMAA MAGI adds Form 2555 line 45
  but not line 50; a missing prior-year IRMAA MAGI is assumed tier 0 (flagged); Medicaid
  non-expansion parent groups and work requirements are not modelled.
- **Locations:** the Abruzzo and Sulmona surcharges are user-provided flat rates that disagree with
  the MEF tables (kept, marked TODO(verify)); Sulmona's population vs the 7% regime limit, Roth
  treatment abroad and the 2027 TUIR recodification are open; the Italian succession tax is null;
  the foreign tax credit is one pro-rata limit.
- **Properties at death:** every property owned at a death (not sold on or before that year;
  rented ones count) is in the estate at its indexed MARKET value (never the assessed value), like
  the home: half to the surviving spouse at a first death (marital deduction), all to the heirs at
  the last. Real estate gets a step-up in basis (IRC 1014), so heirs owe no income tax on the
  gain; each death event notes "Properties: ... passes with step-up". A property sold before the
  death is out of the estate; its net proceeds are in the receiving account instead (see Property
  sale). Values are USD as entered (no FX).
- **Property sale (schema 19):** with a `sold_year` the home or property is sold that year at its
  indexed value. Selling costs (`selling_cost_pct`, default 6%) come off the price; the gain is
  price - costs - cost basis (`purchase_basis`, today's dollars and NOT indexed; blank = the start
  value, so only growth is gain). The taxable gain is long-term capital gain through the year's
  ordinary federal computation (stacked on ordinary income, 0/15/20%, NIIT, state tax, ACA/IRMAA/
  Social Security MAGI), exactly like gains realized in a brokerage account. The net proceeds
  (price - costs - the tax the gain causes, i.e. the year's tax with the sale minus without it)
  are deposited at year end into `sale_proceeds_to` (default: the first taxable, else the first
  cash account; a plan with neither and a sale year is rejected) with basis equal to the amount.
  The sale price is not available to that year's spending (like reinvested Social Security).
  Existing plans with a `sold_year` and no sale settings therefore now receive the proceeds (they
  used to vanish). Simplifications: a loss is not deductible and is not carried over; the IRC 121
  exclusion ($250,000, $500,000 joint, `rules/2026.yaml` `federal.home_sale_exclusion`) applies to
  a home whose `primary_residence` is on, with no 2-of-5-year test, no partial exclusion and no
  surviving-spouse 2-year rule (QSS uses $250,000); a property never gets the exclusion and IRC
  1031 exchanges are not modelled; a foreign-located property is kept in USD and foreign tax on
  the gain is NOT modelled (a note line says so); a sold home leaves the household with nowhere to
  live in the model (no replacement housing cost). Trace step `property_sale:<id>`.
- **Rental income (schema 19):** a property with `rented` on and `monthly_rent` above 0 (and not
  sold) is rented: rent x 12 (indexed with `rent_growth`, default inflation) less vacancy
  (`vacancy_pct`, default 5%), less `rental_expenses_annual` (indexed with inflation), less its
  property tax (now charged, and a Schedule E expense instead of Schedule A) and less
  depreciation, is the net rental income (trace `rental:<id>`). With `monthly_rent` 0 the old
  behaviour stays: no income, no expenses and no property tax. The net is ordinary income
  (Schedule E, not earned income: no payroll tax, no IRA/401(k) wage base) and net investment
  income for NIIT (passive owner, no real-estate-professional exception). The cash (rent less
  vacancy and expenses; property tax comes in as a local cost, depreciation is not cash) is
  household income that reduces withdrawals, and any surplus follows the usual surplus rule.
  Depreciation: straight line over 27.5 years (`federal.rental_recovery_years`) on
  `depreciable_basis` (default 80% of the purchase basis or value, the building share), FULL-YEAR
  convention (a whole year in every rented year, no mid-month proration; the last year takes what
  is left); the clock starts in the plan's start year, depreciation taken before is unknown.
  Passive losses (IRC 469(i), `federal.passive_loss`): all rentals are one activity; a net loss is
  allowed up to $25,000, less 50% of MAGI over $100,000 (the PRIOR year's MAGI from the
  projection; the first year uses the entered prior MAGI, else the year's wages and pensions);
  the rest is suspended in one running balance, used against later net rental income and released
  in full in the year the last rented property is sold (trace `rental_passive`). At sale the
  depreciation taken lowers the basis and that much of the gain (unrecaptured section 1250 gain)
  is taxed as ORDINARY income: the engine has no 25% preferential slice, so the tax is overstated
  where the 25% cap would bind. State and local tax sees positive rental income and the recapture
  as interest and dividends (the profiles have no rental type). Foreign-located rentals are taxed
  US-only (a note says foreign tax is not modelled). The estate is unchanged: market value with a
  step-up, which wipes the depreciation. Home depreciation (home office, etc.) is not modelled.
- **Assessed ratio:** `assessed_ratio` (schema 18, default 1, 0 < ratio <= 1.5) scales the tax base
  of a property (rate x value x ratio, no exemption) and of the home. On the home the ratio comes
  first, then the homeowner exemption (Idaho: 50% of the assessed value, capped) and the
  foreign-property (IVIE) rate; a Messbetrag-based tax (Grundsteuer) does not read the value.
- **Inheritance:** heirs' state tax, estate tax treaties and 691(c) relief are not modelled;
  overlapping inheritance events are taxed per heir independently.
- **Optimizer and comparison:** objectives are in nominal dollars (no discounting); the joint search
  seeds other settings with uniform levels only; there is no "cancel job" endpoint for the
  optimizer, Monte Carlo or recommendation runs.
- **Monte Carlo:** tax rules stay indexed at the inflation assumption, not each path's inflation;
  FX before 1951 is flat; VPW defaults are unverified assumptions; the MC parameter matrix has no UI
  editor (API only); a full result is about 3 MB.
- **Recommendations (12b):** coordinate search can miss interactions between decisions (more passes
  help); for plans with the in-plan Roth conversion box ticked, after-tax 401(k) money is assumed
  converted to Roth every year (after the year's contributions and required distributions, before
  growth; basis tax-free, earnings ordinary income that year; the result is designated Roth, so
  RMD-exempt), with no separate in-service rollover event, no plan-specific conversion limits, and
  no row in the Show-math table for a year without contributions; unticked plans keep the money
  taxable on withdrawal (the plan card warns when after-tax money is on but conversion is off, with
  a one-click enable; the default stays off, and saved plans are never changed); the card also
  says when the contribution limits (415(c) cuts after-tax money first, then the match) applied
  less than you entered in the last run; after-tax contributions are paid from household cash
  flow, and in a year with no surplus the default withdrawal order sells brokerage to cover
  them; traditional IRA contributions are not offered (deduction limits
  are not modelled); one allocation and one spending strategy apply to the whole plan (the spending
  settings are shown per location in its currency); per-location conversion candidates use bracket
  fill levels only, and the optimizer is not run inside the search (refine with it afterwards);
  success rate on 100 paths has a sampling error of a few points, which is why close calls are
  flagged.
- **Deploy:** the Docker image build is checked by CI, not in every development session.

## Development

Requires Python 3.12+ and Node 22+.

```sh
make install     # .venv with the Python package + dev tools, and web/node_modules
make dev         # FastAPI with reload on :8000 + Vite on :5173 (proxies /api)
make check       # ruff, mypy --strict on engine/, eslint + prettier, pytest, vitest
make run         # build the React shell and serve it from FastAPI on http://127.0.0.1:8080
```

Layout: `engine/` (pure engine, package `planner_engine`), `api/` (FastAPI, package `planner_api`),
`web/` (React + TypeScript + Vite), `rules/` (tax-rule YAML), `tests/`, `docker/`, `olares/`.

The app makes no network calls at runtime: the frontend is bundled, and every response carries a
same-origin-only Content-Security-Policy.
