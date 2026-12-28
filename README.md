# Retirement & Tax Planner

A private planner that answers one question: **across the rest of your lives, which mix of account
withdrawals, Roth conversions, Social Security timing and mortgage payoff leaves the most after-tax
money for you and your heirs, without tripping an income cliff?**

It projects your household year by year, shows the math behind every number, and compares
strategies side by side. Everything is typed in by hand and stays on your own computer or server:
no bank links, no accounts, no data sent anywhere.

> **Estimates, not advice.** Results are planning estimates, not tax or financial advice. Check
> decisions with a tax professional.

## What it does

- **Projects** federal tax, Social Security, RMDs, Roth conversions, ACA, Medicaid and IRMAA cliffs,
  mortgage, property sales and rentals, HSAs, and what your heirs keep, year by year.
- **Compares** strategies, claiming ages, withdrawal orders and places to live, with every figure
  expandable to its formula and the rule behind it.
- **Searches** for better choices: a Roth-conversion optimizer, lever analysis, and recommendations
  that score candidates on the same simulated market paths.
- **Stress-tests** plans with Monte Carlo, bootstrap, historical replay and stress scenarios.
- **Models places**: US states, countries and cities as location profiles (local tax, health cost,
  cost of living, treaty and foreign-income rules). Add your own, or let an AI chat draft one.
- **Is honest about gaps**: tax rules carry a source and a verified date, and anything unconfirmed
  blocks only the runs that need it. See [Known gaps](docs/KNOWN_GAPS.md).

## Install

Everything runs on your own computer. Pick one route.

| You have | Use |
|---|---|
| Windows, no Docker | [Windows installer](#2-windows-download-no-docker) |
| Docker Desktop (Windows, Mac, Linux) | [Docker kit](#1-docker-windows-mac-linux) |
| A Mac | [Docker kit](#3-mac) (a native Mac app is not built yet) |
| An Olares server | [Deployment guide](docs/DEPLOYMENT.md) |

### 1. Docker (Windows, Mac, Linux)

1. Install **Docker Desktop** (download it from docker.com) and start it.
2. Download `RetirementPlanner-Docker-Kit-<version>.zip` from the latest
   [release](https://github.com/coryisakson/RetirementPlanner/releases/latest) and unzip it.
   Then run the installer — it creates `~/RetirementPlanner` (Windows:
   `%USERPROFILE%\RetirementPlanner`), pulls the image, starts the app and opens your browser:
   - Windows: double-click `install.cmd` (it runs `install.ps1` for you; if SmartScreen warns, choose
     More info, then Run anyway). Or in PowerShell: `powershell -ExecutionPolicy Bypass -File .\install.ps1`
   - Mac / Linux: `sh install.sh`
3. Open <http://127.0.0.1:8080> if it did not open by itself. The app only listens on your own
   computer, not on your network.

**Just want to try it? One line, no download** — Windows, Mac or Linux, with Docker Desktop running:

    docker run -d --name retirement-planner -p 127.0.0.1:8080:8080 -v planner-data:/data --restart unless-stopped ghcr.io/coryisakson/retirementplanner:stable

That runs the verified `stable` release and keeps plans in the `planner-data` volume, but it skips
the kit's weekly-update setup and backup-before-update — for those, use the kit above.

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
- Status: CI builds the installer, installs it silently and runs a self-test on a Windows runner, and
  the app has been installed and opened on a real Windows PC, in its own window. If the embedded window
  (WebView2) is unavailable the app opens in your default browser instead.

### 3. Mac

Use the Docker route. The Docker image is also built for Apple silicon (linux/arm64). Each release
also carries an experimental, unsigned Intel Mac zip that has been built but never opened on a real Mac;
a native Apple-silicon app is not built yet.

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

## Quick start

1. Open the app and choose **New plan (guided)** for a six-step wizard, or **New plan from sample**
   to start from an example couple and edit it (with plans already saved, the sample and import options are under **Other ways to start**).
2. Fill in household, accounts, income, health and locations on the **Inputs** tabs. Every field
   has a **?** with a plain-English explanation and a source link.
3. Read the **Overview**: net to heirs, ending balance, lifetime federal tax, and whether the plan
   is funded or runs short. Open any number to see its math.
4. Try strategies in the **Active strategy** bar, test them with **Monte Carlo**, and run
   **Recommendations**. Save a version whenever you like; versions are immutable and can be compared.

New to the app? Read the [First 5 minutes](docs/USER_GUIDE.md#first-5-minutes) guide.

The [user guide](docs/USER_GUIDE.md) walks through every page.

## Ask an AI assistant about your plan (optional)

Off by default. With an access token set, a chat app such as Claude Desktop can read your plan, make
changes to the draft (always undoable) and answer "what if" questions. The Windows app has a one-click
**Connect to Claude Desktop** button in the footer. Whatever the assistant reads goes to the provider
of the model behind it. Setup for every install type, what works and what does not, and privacy:
[Use an AI assistant with your plan](docs/MCP.md).

## How the model treats your money

- **Leftover income is spent, not silently invested.** While you work, income left after tax,
  contributions and planned spending shows as extra spending; to invest more, enter a yearly
  contribution on an account. Every reinvestment is an explicit option and is reported in the
  outputs. See [Leftover income](docs/LEFTOVER_INCOME.md).
- **Tax law is data**, in `rules/*.yaml`, each value with a source and a verified date; future years
  are inflation-indexed and marked "projected rule".
- **Markets are assumptions, not forecasts**, drawn from a bundled historical dataset.
- **Your data** is one SQLite file you can export, back up or delete. See
  [Data and backups](docs/DATA_AND_BACKUPS.md).

## Documentation

| Guide | What is in it |
|---|---|
| [User guide](docs/USER_GUIDE.md) | Every page, tab and panel, and the full flow |
| [Leftover income](docs/LEFTOVER_INCOME.md) | Where surplus cash goes and every money movement |
| [AI assistant (MCP)](docs/MCP.md) | Connect Claude Desktop or another chat app: setup per install type, tools, undo, privacy |
| [Chat tools reference](docs/CHAT.md) | What each chat tool does and the `what_if` formats |
| [Adding a place](docs/LOCATIONS.md) | Location profiles, including the AI-chat route |
| [Claim at 62 and reinvest](docs/SOCIAL_SECURITY_EARLY_CLAIM.md) | The early-claim setting and its comparison |
| [HSA medical while working](docs/HSA_MEDICAL_WHILE_WORKING.md) | Leaving the HSA invested while working |
| [Health costs](docs/HEALTH_COSTS.md) | Premiums charged to cash, costs by phase, the total budget |
| [Alternative holdings](docs/ALTERNATIVE_HOLDINGS.md) | Metals, crypto, art and collectibles: tax classes, defaults, sales |
| [Data and backups](docs/DATA_AND_BACKUPS.md) | Where plans live, backup, upgrades |
| [Upgrades](docs/UPGRADES.md) | Automatic updates, channels, rollback, cutting a release |
| [Deployment](docs/DEPLOYMENT.md) | Olares and Docker Compose from source |
| [Known gaps](docs/KNOWN_GAPS.md) | What is not modelled and what to re-check |
| [Performance](docs/PERFORMANCE.md) | Benchmarks and caching |
| [Settings placement](docs/SETTINGS_PLACEMENT.md) | Which setting lives where, and why |
| [Design notes](docs/DESIGN_NOTES.md) | Type scale, colour tokens, buttons, breakpoints |
| [Development](docs/DEVELOPMENT.md) | Build, test and repository layout |
| [BRIEF.md](BRIEF.md), [CLAUDE.md](CLAUDE.md) | The full product brief and the engineering rules |

## Privacy and security

The app makes no network calls at runtime apart from the update check (on by default in the Windows app,
Docker and Olares; it checks once at start; switch it off with the footer checkbox or `RP_UPDATE_CHECK=0`). The frontend is bundled, every response carries a same-origin-only
Content-Security-Policy, and the Docker install listens on `127.0.0.1` only. Rule and dataset sources
are click-through links, never fetched.

## Contributing

See [Development](docs/DEVELOPMENT.md). `make check` runs the linters, strict type checking and
every test before a change is merged.
