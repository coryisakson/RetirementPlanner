# Talking to the planner from a chat app (MCP)

The planner serves an [MCP](https://modelcontextprotocol.io) endpoint at `/mcp`, so a chat app you
already use (Claude Desktop, Open WebUI, Hermes) can read your plan, change it, and ask "what if"
questions. This is phase 1 of [CHAT_DESIGN.md](CHAT_DESIGN.md); the built-in chat panel, voice and
the Focus view come later.

## Claude Desktop in three steps (Windows and Mac desktop app)

1. **Install Retirement Planner** and open it.
2. **Click "Connect to Claude Desktop"** in the footer at the bottom of the page. There is nothing to
   copy or type: the planner writes the connection into Claude Desktop's settings for you (it keeps
   a backup of the old file next to it, and it refuses to touch a settings file it cannot read).
3. **Restart Claude Desktop.** Close it completely (right-click its tray icon, Quit) and open it
   again. Then ask: *Add a Roth IRA with $40,000 to my plan.*

Keep Retirement Planner open while you chat; if it is closed, Claude answers "Open Retirement
Planner first, then try again." The footer button turns into **Disconnect**, which removes only the
planner's entry. The planner's program path stays the same when you update it, so you do not
reconnect after an update (if you move or reinstall it somewhere else, click Connect again).

The plan figures go to whichever model your chat app uses. With a cloud model that means the
provider sees them; with a local model they stay on your machine.

Docker, Olares and other chat apps use the manual steps below.

## What it does and does not do

- **Edits go to the draft.** A chat edit changes the plan's draft (the same draft the browser
  autosaves), never a saved version. The open browser updates within a moment, highlights the
  changed fields and shows "From chat: ... Undo". Saving a version stays a button you press, unless
  you switch on the autosave setting below.
- **Every edit is read back.** The answer lists each field with its value before and after, the new
  draft revision, any assumption the tool made (it says so) and the change in four headline numbers:
  net to heirs, ending balance, lifetime federal tax and the first shortfall year.
- **A bare contribution amount means per year**, in today's dollars. The read-back says so.
- **`what_if` never edits.** It runs your plan and variants of it side by side and answers with the
  differences. To make one of them real, ask again with `keep`; that is an ordinary change you can undo.
- **Undo** reverses the newest draft change, whoever made it, and can itself be undone. It stops
  working once the draft is saved as a version or discarded.
- The plan figures go to whichever model your chat app uses. With a cloud model that means the
  provider sees them; with a local model they stay on your machine. The planner itself makes no
  outbound calls for this.

## 1. Turn it on

The endpoint is **off until you give it a token**; every request needs `Authorization: Bearer <token>`.
Either set an environment variable on the planner (at least 16 characters):

```
RP_MCP_TOKEN=<a long random string>
```

or let the planner write one into `secrets.json` next to `planner.db` (file mode 600; the file is
never part of a plan export, a version or the database backups the app makes, which hold
`planner.db` only):

```
docker compose exec planner python -m planner_api.assistant.secrets
```

That prints the token once and leaves an existing one alone. Without Docker, run
`python -m planner_api.assistant.secrets` with `DATA_DIR` set as for the app. The environment
variable wins over the file. Treat the token like a password: anyone who has it can change your plan.

### Who can connect

`/mcp` is meant for this machine. Besides the token, it refuses any request whose `Host` header is
not `localhost`, `127.0.0.1` or `[::1]`, which also stops a web page from reaching it through DNS
rebinding. To let another container on the same host in (Open WebUI, Hermes), name the host it uses
for the planner, for example `RP_MCP_ALLOWED_HOSTS=planner:*` for `http://planner:8080/mcp`
(comma-separate several).

The check is on the name used, not on the client's address, so also keep the port itself private:
publish it as `127.0.0.1:8080:8080` in `compose.yaml` if nothing else on your network should see
the planner. (The planner has no sign-in of its own.)

The MCP software development kit used is the official Python `mcp` package. On the server side it
only listens; it does not call out and has no telemetry (its tracing hooks are the no-op
OpenTelemetry API with no exporter installed). A test checks that every socket connection made
while the tools run is to `127.0.0.1`.

## 2. The tools

| Tool | What it does |
| --- | --- |
| `get_summary` | People, accounts and balances, spending, the four headline numbers, the draft revision, the other plans |
| `get_inputs` | The inputs, or one part (`spending`, `accounts`, `accounts.<id>`, `taxpayer.social_security`) |
| `add_account` | Adds cash, brokerage, traditional IRA, Roth IRA, 401(k) or HSA with a balance (and an optional per-year contribution) |
| `set_parameter` | Sets one input from a fixed list: spending, inflation, the four asset returns, last year, and per person the retirement date, wages, life expectancy, Social Security claim age and benefit |
| `undo` | Undoes the newest draft change |
| `show_tab` | Opens a tab in the browser that has the planner open |
| `what_if` | Compares variants without changing the plan (below) |

Without `plan_id` a tool uses the most recently changed plan; `get_summary` lists the others.
Rates are in percent (`5` and `"5%"` both mean 5%). `set_parameter` accepts a date shift for dates:
`"+6 months"`.

An edit the calculator cannot run (for example after-tax money into a 401(k) that does not allow it)
is refused with the calculator's own message and changes nothing. Removing accounts and widening what
`set_parameter` may touch are not part of this phase.

### `what_if`

Give `changes` (one variant) or `variants` (up to 8, each `{"label", "changes"}`). A change is one of:

```json
{"op": "set_parameter", "path": "taxpayer.retirement_date", "value": "+6 months"}
{"op": "update_account", "account_id": "alex-401k",
 "extra_contribution": {"per_year": 100, "years": 2, "start_year": 2027, "type": "after_tax"}}
{"op": "update_account", "account_id": "my-ira", "fixed_return": 5}
{"op": "add_account", "kind": "roth_ira", "balance": 40000}
```

Each variant answers with a `reading` (what was understood, so a misheard number is caught), its
headline numbers, the change from your plan, and a suggested `view` (a tab to open with `show_tab`).
With several variants the later ones also carry the change from the first, so "5% against 8%" reads
directly. A variant the calculator cannot run reports its error and the others still run. Four or
more variants run on the worker pool; fewer run in the server process.

- *"$100 more a year to the after-tax 401(k) for 2 years"*: `extra_contribution`. The years default
  to the plan's first year; for "the next 2 years" say which year they start.
- *"Retire 6 months later"*: `set_parameter` on the retirement date with `"+6 months"`.
- *"5% against 8% on the traditional IRA"*: two variants with `fixed_return`. A fixed return replaces
  the account's asset mix for every year and on every market path until removed
  (`"fixed_return": null`).

## 3. Connect a chat app

Start the planner (`docker compose up`, then `http://localhost:8080`), set the token, and open the
plan you want to talk about in the browser. In each app use the URL `http://localhost:8080/mcp`
(or the host name you allowed above) and the token.

### Claude Desktop

Claude Desktop starts local programs, so use the shim that ships with the planner. It reads the
token from its environment (not the command line) and forwards to the endpoint. Add this to
`claude_desktop_config.json` (Settings, Developer, Edit Config) and restart Claude Desktop:

```json
{
  "mcpServers": {
    "retirement-planner": {
      "command": "/path/to/the/planner/python",
      "args": ["-m", "planner_api.assistant.stdio_shim", "--url", "http://127.0.0.1:8080/mcp"],
      "env": {"RP_MCP_TOKEN": "<the token>"}
    }
  }
}
```

`command` is a Python that has the planner's packages installed (a checkout's `.venv/bin/python`, or
for Docker `docker` with `args` of `["exec", "-i", "-e", "RP_MCP_TOKEN", "<container>", "python",
"-m", "planner_api.assistant.stdio_shim", "--url", "http://127.0.0.1:8080/mcp"]`). Claude asks before
each tool runs unless you allow it. Then try: "Add a Roth IRA with $40,000 to my plan."

### Open WebUI

Open WebUI (v0.6.31 or later) speaks MCP natively, and only over Streamable HTTP, which `/mcp` is.
As an admin open the external tools settings (Admin Settings, then Integrations or External Tools,
depending on the version), add a server of type **MCP (Streamable HTTP)** with the URL
`http://<planner host>:8080/mcp`, authentication **Bearer** and the token, then switch the tool on
for the model or chat. If Open WebUI runs in another container, add that host name to
`RP_MCP_ALLOWED_HOSTS` as described above.

### Hermes

Hermes has a native MCP client. Add the planner to `~/.hermes/config.yaml` and restart Hermes:

```yaml
mcp_servers:
  planner:
    url: "http://127.0.0.1:8080/mcp"
    headers:
      Authorization: "Bearer <the token>"
    timeout: 180
```

The tools appear as `mcp_planner_add_account`, `mcp_planner_what_if` and so on. Messaging (texting,
voice notes) happens in Hermes, not in the planner: the planner has no messaging code. Keep Hermes
to your own chat with it, because a message from anyone else could steer it into editing your plan;
`undo` is always there as the way back.

## 4. Autosave a version after a chat edit

Off by default. When on, a chat edit that was applied (a write tool, or `what_if` with `keep`) also
saves a version of the plan, with a note like "Auto-saved after chat edit: added a Roth IRA,
$40,000", so each change has a saved point to open or compare. Turn it on in the page footer ("Save
a version after each chat edit"; in the desktop app it is hidden until Claude Desktop is
connected, and on Docker or Olares, where the app cannot tell, it stays with a note saying it only
matters for chat edits), or with `PUT /api/settings/chat-autosave` and
`{"enabled": true}`. `what_if` alone never saves anything. After an autosave the draft is gone (the
new version is the plan), so `undo` no longer applies to that edit: open the earlier version from
the history instead. The notice in the browser says "Saved as version N" in place of its Undo button,
and the plan page moves on to the new version if it was on the newest one.

## 5. If something does not work

| You see | Meaning |
| --- | --- |
| 503 "MCP is off" | No token is set (section 1) |
| 401 | The token is missing or wrong |
| 421 or 403 | The host name in the URL is not allowed (`RP_MCP_ALLOWED_HOSTS`) |
| "No browser has the planner open" from `show_tab` | Nothing moved; open the planner in a browser |
| "The plan changed while this edit was being prepared" | You edited in the browser at the same moment; ask again |
| "The engine cannot run the plan with that edit: ..." | The edit breaks a rule of the calculator; nothing was changed |
