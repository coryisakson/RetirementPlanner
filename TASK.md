# TASK: One-click "Connect to Claude Desktop" for the Windows (and Mac) desktop app

Follow the repo's CLAUDE.md. Background: docs/CHAT.md and docs/CHAT_DESIGN.md (chat control Phase 1 is
merged: `/mcp` endpoint, `api/planner_api/assistant/stdio_shim.py`, token from `RP_MCP_TOKEN` or
`secrets.json` via `planner_api.assistant.secrets`). Desktop packaging: `desktop/` (launcher.py,
build_windows.py, windows/installer.iss), `.github/workflows/desktop-windows.yml`, and
`docs/UPGRADES.md`.

**PRIVACY: synthetic data only. Never read or print Cory's plans or database. Do not touch the live
Olares app.**

## Goal

A non-technical person who installed the Windows desktop app clicks one button and Claude Desktop can
use the planner. No Python, no JSON editing, no token copy-paste, no command line.

## Design (decided; do not redesign)

1. **The shim is built into the desktop exe.** `RetirementPlanner.exe --mcp-shim` runs the existing
   stdio shim (reuse `stdio_shim.py`, do not fork it). No separate Python is needed. It must work in
   the PyInstaller bundle (add the needed hidden imports/collect-all for `mcp`, `httpx2`, `anyio`;
   `desktop/build_windows.py`), and it must not open the GUI window or a console flash for the
   stdio use (stdout is the protocol channel: nothing else may print to it).
2. **No token and no URL in Claude's config.** The shim, in `--mcp-shim` mode, finds both itself:
   - port: the desktop launcher already picks a free port each run; make it write
     `<DATA_DIR>/desktop-port.json` (port + pid, removed on exit; tolerate stale files by checking the
     port answers `/api/health`);
   - token: read from `<DATA_DIR>/secrets.json` (same helper the server uses).
   If the app is not running, the shim answers MCP `initialize` and each tool call with a clear,
   plain-language error: "Open Retirement Planner first, then try again." (do not crash or hang).
   `--url` and `RP_MCP_TOKEN` keep working for the Docker/Olares path (explicit values win).
3. **Connect button in the app, desktop only.** New endpoints, 409 on non-desktop installs (same gate
   as `/api/update/apply`):
   - `GET /api/assistant/claude-desktop` returns `{supported, config_path, connected, claude_found}`;
   - `POST /api/assistant/claude-desktop` ensures a token exists (create via the existing secrets
     helper, only if missing), then merges `mcpServers["retirement-planner"] = {command: <installed
     exe path, from sys.executable when frozen>, args: ["--mcp-shim"]}` into Claude Desktop's config:
     Windows `%APPDATA%\Claude\claude_desktop_config.json`, macOS
     `~/Library/Application Support/Claude/claude_desktop_config.json`. Create the folder/file if
     absent. Keep every other key and server byte-for-byte meaningful (parse JSON, update, write
     atomically via temp file + replace), copy the old file to `claude_desktop_config.json.bak-<timestamp>`
     first, keep the 3 newest backups, and refuse with a clear message (no write) if the existing file
     is not valid JSON;
   - `DELETE` removes only our entry.
   The running server must accept the newly created token without a restart. Check how the server
   reads the token (per request vs at startup); if it is read at startup, make it per request (small,
   tested change) and say so in the report.
4. **UI**: on the desktop app only, a small "Connect Claude" card in the existing settings/footer area
   where the chat-autosave toggle lives. Plain words: a **Connect to Claude Desktop** button, then
   "Connected. Close Claude Desktop completely (right-click its tray icon, Quit) and open it again.
   Then ask: Add a Roth IRA with $40,000 to my plan." Show a **Disconnect** button when connected and
   a gentle note when `claude_found` is false ("Claude Desktop does not seem to be installed; you can
   connect now and install it later"). Add help text per the repo's `help.ts` conventions (short text
   cap 240 chars). Hide the card entirely on Docker/Olares.
5. **Docs**: add a short non-technical "Claude Desktop in three steps" section at the top of
   `docs/CHAT.md` (install planner, click Connect, restart Claude), keeping the existing manual
   instructions below for Docker/Olares users. Mention that plan figures go to whichever model the chat
   app uses. Update `docs/UPGRADES.md` only if the update flow is affected (the exe path is stable
   across updates; confirm and state it).

## Tests (write first)

- pytest: config merge (creates new file, preserves other servers and keys, replaces only our entry,
  backup and pruning, invalid JSON refused with no write, atomic write, remove entry, idempotent
  connect), port-file write/stale handling, shim discovery of port and token, shim "app not running"
  message, 409 on non-desktop, token accepted without restart.
- vitest for the card (supported/unsupported, connected/not, claude_found false).
- CI: extend `.github/workflows/desktop-windows.yml` (do not weaken existing steps) so that after the
  silent install it: starts the INSTALLED exe headless with a temp `APPDATA` and temp data dir, calls
  `POST /api/assistant/claude-desktop`, asserts the written config JSON points at the installed exe,
  then launches the command from that config (`<exe> --mcp-shim`), sends an MCP `initialize` and
  `tools/list` over stdin and asserts the 7 tools come back. That is the real proof; keep it
  deterministic and with timeouts. If the GUI window blocks headless start, add a `--no-window` flag
  to the launcher (tested) rather than skipping the step.
- `make check` must pass with exit 0. Do not weaken or delete tests.

## Out of scope

Remote Olares connections from the desktop shim, OAuth/public connectors, Claude on Android/web, macOS
notarization, auto-restarting Claude Desktop, and any change to the 7 tools. If you need something
beyond this list (a schema bump, an engine change), STOP and report.

## Rules for the run

- One commit per logical piece (shim mode + port file; token/server change if any; endpoints; UI;
  docs; CI step), each with a conventional message. `git status` clean at the end.
- Do NOT push, open a PR, merge or deploy. Leave `TASK.md` out of your commits (it is removed on this
  branch; restore nothing).
- Final report: commit hashes, test counts, what the CI step proves and what only a real Windows PC
  with Claude Desktop can prove (the GUI, SmartScreen, Claude's own restart), and any deviation.
