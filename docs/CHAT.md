# Talking to the planner from a chat app (MCP)

The planner serves an [MCP](https://modelcontextprotocol.io) endpoint at `/mcp`, so a chat app you
already use (Claude Desktop, Open WebUI, Hermes) can read your plan, change it, and ask "what if"
questions. This is phase 1 of [CHAT_DESIGN.md](CHAT_DESIGN.md); the built-in chat panel, voice and
the Focus view come later.

## Setting it up

Turning it on, the token, the Windows one-click connect and every client are in
[MCP.md](MCP.md). This page is the reference for what the tools do.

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

## 1. The tools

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

## 2. Autosave a version after a chat edit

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
