# Use an AI assistant with your plan (MCP)

This guide is for anyone who wants to ask an AI chat app questions about their plan, or have it
make a change, without being a developer. Back to the [README](../README.md).

## What it is

The planner can let a chat app you already use (Claude Desktop is the one that is tested) read your
plan and change it. The link between them is called **MCP** (Model Context Protocol): a standard way
for a chat app to call a small set of tools. You say "add a Roth IRA with $40,000 to my plan" and the
assistant calls the planner's `add_account` tool; you see the account appear in your browser.

- **It is off until a secret access token exists.** Nothing can connect without it.
- **It changes the draft, never a saved version.** Every change can be undone (see [Undo](#undo)).
- **The planner still does the math.** The assistant only asks the planner's own calculator and
  reports its answer. Treat what the assistant says as an estimate, not tax advice.
- **Your figures go to the assistant's provider.** Read [Privacy and security](#privacy-and-security)
  before you switch it on.

Reference for the tools and their options is in [CHAT.md](CHAT.md). Design background is in
[CHAT_DESIGN.md](CHAT_DESIGN.md).

## Which route is yours

| How you run the planner | Turn it on | Connect Claude Desktop |
|---|---|---|
| [Windows download](../README.md#2-windows-download-no-docker) (desktop app) | Automatic | One click: the **Connect** card in the footer |
| [Docker kit or one-line `docker run`](../README.md#1-docker-windows-mac-linux) | One command | Edit Claude Desktop's settings file by hand |
| [Olares](DEPLOYMENT.md) | A setting on the app | In-cluster apps only (Open WebUI, Hermes); see below |
| From source (`make run`) | One command | Edit Claude Desktop's settings file by hand |

There is no supported native Mac app (releases carry an experimental, untested Intel Mac zip),
so on a Mac use the Docker route.

## Windows desktop app

1. Install and open Retirement Planner.
2. Scroll to the footer. A card labelled **Connect Claude** shows a button **Connect to Claude
   Desktop**. (The card only exists in the desktop app. On Docker and Olares you will not see it.)
3. Click it. The planner creates the access token for you, stores it in `secrets.json` inside its
   data folder (`%LOCALAPPDATA%\RetirementPlanner\data` unless `RP_DATA_DIR` is set), and adds one
   entry named `retirement-planner` to `%APPDATA%\Claude\claude_desktop_config.json`. The entry runs
   `RetirementPlanner.exe --mcp-shim`. The token is not written into Claude's file.
4. **Close Claude Desktop completely** (right-click its tray icon, Quit) and open it again.
5. Ask: *Add a Roth IRA with $40,000 to my plan.*

What to expect:

- The planner makes a backup of Claude's settings file next to it
  (`claude_desktop_config.json.bak-<date>-<time>`; the three newest are kept) and leaves every other
  entry alone. If the file is not valid JSON, the planner refuses to touch it and tells you.
- The button turns into **Disconnect**, which removes only the planner's entry.
- If Claude Desktop is not found, the card says so; you can connect now and install it later.
- **Keep Retirement Planner open while you chat.** If it is closed, Claude answers "Open Retirement
  Planner first, then try again."
- The entry points at the program, not at a version, so updating the planner does not need a
  reconnect. If you move or reinstall the app somewhere else, click **Connect** again.

Not verified here: Claude Desktop installed from the Microsoft Store may keep its settings file
somewhere other than `%APPDATA%\Claude`. If **Connect** succeeds but Claude does not list the
planner, check which folder your copy of Claude Desktop reads its settings from.

## Docker (family kit or one-line install)

### 1. Create the token

Run this once, in the folder the installer made (`~/RetirementPlanner`, on Windows
`%USERPROFILE%\RetirementPlanner`):

```
docker compose exec planner python -m planner_api.assistant.secrets
```

If you started the app with the one-line `docker run ... --name retirement-planner` command instead,
use `docker exec retirement-planner python -m planner_api.assistant.secrets`.

It prints the token **once** and stores it in `secrets.json` in the data volume (mode 600). If a
token already exists it prints "already has an mcp_token; it was not changed." To read it again:
`docker compose exec planner cat /data/secrets.json`. No restart is needed. The token must be at
least 16 characters; one you set yourself with the `RP_MCP_TOKEN` environment variable
(for example under `environment:` in `compose.yaml`) takes precedence over the file.

The kit publishes the app on `127.0.0.1:8080` only, so only this computer can reach
`http://127.0.0.1:8080/mcp`.

### 2. Connect Claude Desktop

Claude Desktop starts local programs, so it needs a go-between: the planner ships a small one
(`planner_api.assistant.stdio_shim`). With Docker, Claude runs it inside the container. Open Claude
Desktop's settings file (Windows `%APPDATA%\Claude\claude_desktop_config.json`, Mac
`~/Library/Application Support/Claude/claude_desktop_config.json`) and add this entry. Use the
container name from `docker ps` (the one-line install names it `retirement-planner`):

```json
{
  "mcpServers": {
    "retirement-planner": {
      "command": "docker",
      "args": ["exec", "-i", "-e", "RP_MCP_TOKEN", "<container name>", "python",
               "-m", "planner_api.assistant.stdio_shim", "--url", "http://127.0.0.1:8080/mcp"],
      "env": {"RP_MCP_TOKEN": "<your token>"}
    }
  }
}
```

If the file already has other `mcpServers`, add only the `retirement-planner` entry inside it. Then
fully quit and reopen Claude Desktop. Docker must be running when you chat.

Not verified here: the automated tests run the go-between against the HTTP endpoint and the
Windows build runs it from the one-click entry, but the `docker exec` form above has not been run
end to end.

## Olares

1. In the app's environment settings set **`RP_MCP_TOKEN`** to a secret of 16 or more characters.
   Leaving it empty keeps MCP off. (The setting is applied on change; where exactly it appears in
   the Olares screens depends on your Olares version and has not been checked here.)
2. Other apps on the same Olares can then call `http://retirementplanner-svc:8080/mcp` with the
   header `Authorization: Bearer <your token>`. The chart already allows that service name (in
   `RP_MCP_ALLOWED_HOSTS`, see `olares/retirementplanner/templates/deployment.yaml`) and exposes an
   internal-only entrance for it, so Open WebUI or Hermes on the same Olares can use it.
3. Connect them as in [Other chat apps](#other-chat-apps-not-tested-here).

Reaching the planner from Claude Desktop on a laptop outside the cluster is not set up or tested.

## From source

```
DATA_DIR=./data .venv/bin/python -m planner_api.assistant.secrets
make run
```

Use the same `DATA_DIR` for both (`make run` defaults to `./data`). Or skip the file and start with
`RP_MCP_TOKEN=<token, 16+ characters> make run`. The address is `http://127.0.0.1:8080/mcp`
(`make dev-api` serves it on port 8000; the Vite dev server does not forward `/mcp`).

For Claude Desktop, add the entry shown in the Docker section but with the checkout's Python:

```json
"retirement-planner": {
  "command": "/absolute/path/to/RetirementPlanner/.venv/bin/python",
  "args": ["-m", "planner_api.assistant.stdio_shim", "--url", "http://127.0.0.1:8080/mcp"],
  "env": {"RP_MCP_TOKEN": "<your token>"}
}
```

## Other chat apps (not tested here)

These speak MCP over HTTP. The steps come from the apps' own documentation; none has been run
against the planner for this guide.

- **Open WebUI** (version 0.6.31 or later, per its documentation; it speaks MCP only over Streamable
  HTTP, which `/mcp` is): as an admin, open the external tools settings (Admin Settings, then
  Integrations or External Tools, depending on the version), add a server of type *MCP (Streamable
  HTTP)* with the planner's URL, authentication **Bearer** and the token, then switch the tool on for
  the model or chat.
- **Hermes**: add the planner to `~/.hermes/config.yaml` and restart Hermes:

  ```yaml
  mcp_servers:
    planner:
      url: "http://127.0.0.1:8080/mcp"
      headers:
        Authorization: "Bearer <your token>"
      timeout: 180
  ```

  Keep Hermes to your own chat; a message from anyone else could steer it into editing your plan.
  The planner itself has no messaging code.
- **Claude Code**: `claude mcp add --transport http retirement-planner http://127.0.0.1:8080/mcp
  --header "Authorization: Bearer <token>"` should work; check `claude mcp add --help` for your
  version.

If another container is the client, the planner must be told its address:
`RP_MCP_ALLOWED_HOSTS=<host name the client uses>:*` (comma-separate several). By default the
planner refuses any request whose `Host` is not `localhost`, `127.0.0.1` or `[::1]`.

## What does not work

- **Cloud connectors** (the web versions of Claude, ChatGPT and similar) run on the provider's
  servers and need a public HTTPS address. The planner listens on your own computer only, has no
  sign-in of its own, and refuses host names it has not been told about. Exposing it to the internet
  is not supported and is not recommended.
- **A phone app on its own** cannot reach `127.0.0.1` on your computer for the same reason.
- **A supported native Mac or Linux desktop app** does not exist, so there is no Connect card there.

## What you can ask

The assistant picks the tool; you just describe what you want. Without a plan named, it uses the
plan you changed most recently.

| Tool | What it does | Try asking |
|---|---|---|
| `get_summary` | People, accounts and balances, spending, four headline numbers, other plans | "Summarise my plan." |
| `get_inputs` | The plan's inputs, or one part (`spending`, `accounts`, `taxpayer.social_security`) | "What Social Security claim ages am I assuming?" |
| `add_account` | Adds an account (cash, brokerage, traditional IRA, Roth IRA, 401(k)/403(b)/457(b), HSA) with a balance | "Add a Roth IRA with $40,000." |
| `set_parameter` | Sets one input from a fixed list: spending, inflation, health inflation, the stock, bond, cash and real-estate returns, end year, and per person the retirement date, wages, life expectancy and Social Security claim age and benefit | "Set spending to $90,000 a year." "Move my retirement date six months later." |
| `what_if` | Runs your plan and variants of it side by side and reports the differences; changes nothing | "What if I retire six months later?" "Compare 5% against 8% on my traditional IRA." |
| `undo` | Reverses the newest draft change | "Undo that." |
| `show_tab` | Opens a tab in the browser that has the planner open | "Show me the Roth conversion tab." |

Notes:

- A bare contribution amount means **per year**, in today's dollars. The answer says so.
- Rates are in percent (`5` and `"5%"` both mean 5%).
- Every change is read back: the field, its value before and after, and how four headline numbers
  moved (net to heirs, ending balance, lifetime federal tax, first shortfall year). Check the
  read-back; if the assistant misheard a number, say so and it can correct it.
- `set_parameter` refuses anything not on its list, and an edit the calculator cannot run is
  refused with its own message and changes nothing.
- To make a `what_if` variant real, ask for it: "Do the six-month version." That is an ordinary
  change you can undo.
- `show_tab` only works while a browser has the planner open.

The request formats for `what_if` are in [CHAT.md](CHAT.md#what_if).

## Undo

- Say "undo" to the assistant, or press **Undo** on the notice that appears in the planner page
  ("From chat: ... Undo").
- Undo reverses the newest draft change, whoever made it (chat or browser), and an undo can itself
  be undone.
- It stops working once the draft has been saved as a version or discarded. Open an earlier saved
  version from the history instead.
- The footer switch **Save a version after each chat edit** (off by default) saves a version after
  every applied chat edit, so each change is a saved point. After one, the notice says "Saved as
  version N" and there is no Undo for that edit. In the desktop app the switch is hidden until
  Claude Desktop is connected. On Docker and Olares it is always shown, with a note that it only
  matters for chat edits.

## Privacy and security

- **What leaves your computer.** Whatever the assistant reads or you type goes to the model behind
  your chat app. For Claude Desktop that is Anthropic's service. That can include names, birth and
  retirement dates, wages, account names and balances, spending, Social Security inputs, plan names
  and the computed headline numbers, plus everything you say in the chat. With a local model it
  stays on your machine. Decide that before you connect.
- **The planner itself makes no outbound call for this feature.** It only listens. A test checks
  that every connection made while the tools run is to `127.0.0.1`.
- **The token is a password.** Anyone with it who can reach the endpoint can read and change your
  plans. It lives in `secrets.json` next to `planner.db` (and in your environment, if you set it
  there), never in plan exports, saved versions or the app's own database backups. On the Docker and
  source routes it is also in Claude Desktop's settings file in plain text; the Windows Connect
  route avoids that.
- **Keep the port private.** The planner has no sign-in of its own. The Docker kit publishes it on
  `127.0.0.1` only; keep it that way unless you understand the risk.
- **Not tax advice.** The assistant's wording is its own. The numbers come from the planner's
  estimates; check decisions with a tax professional.
- To revoke access, delete the `mcp_token` line from `secrets.json` (and unset `RP_MCP_TOKEN`);
  the endpoint answers "MCP is off" again. Click **Disconnect** on Windows to remove Claude's entry.

## If something does not work

| You see | Meaning and fix |
|---|---|
| Claude does not list the planner | Quit Claude Desktop completely (tray icon, Quit) and reopen it. Check the settings file has a `retirement-planner` entry |
| "Open Retirement Planner first, then try again." | The desktop app is not running; start it |
| "In Retirement Planner, click Connect to Claude Desktop, then try again." | The desktop app has no token yet; click **Connect** |
| `503` "MCP is off" | No token of 16+ characters is set. See your route above |
| `401` | The token is missing or wrong |
| `400`, `403` or `421` on a request | The host name in the URL is not allowed; set `RP_MCP_ALLOWED_HOSTS` |
| "No browser has the planner open" from `show_tab` | Nothing moved; open the planner in a browser |
| "The plan changed while this edit was being prepared" | You edited in the browser at the same moment; ask again |
| "The engine cannot run the plan with that edit: ..." | The edit breaks a rule of the calculator; nothing was changed |
| "There is nothing to undo on this plan." | The draft was saved or discarded, or there is no change to reverse |
| The Windows **Connect** button reports an error | Claude's settings file is not valid JSON or cannot be written; the message names the file and says it was left unchanged |

## What has and has not been verified

Checked against the code and its automated tests: the endpoint, token and host rules, the seven
tools and their options, the Windows one-click connect (including a headless run of the installed
program on Windows in CI), the go-between's behaviour, the Olares settings and in-cluster address,
and the commands above that start the planner or create the token.

Not verified for this guide: Open WebUI, Hermes and Claude Code against a live planner; the
`docker exec` form of the Claude Desktop entry; Claude Desktop from the Microsoft Store; the Olares
settings screens; anything on a Mac.
