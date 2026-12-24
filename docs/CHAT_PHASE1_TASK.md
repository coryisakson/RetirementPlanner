# TASK: Chat control, Phase 1

Build row 1 of the "Build plan" in [CHAT_DESIGN.md](CHAT_DESIGN.md). Follow the repo's CLAUDE.md.
Read CHAT_DESIGN.md in full first: it is the source of truth, and its "Decisions (Cory, Dec 24,
2026)" table overrides anything older.

**PRIVACY: synthetic scenarios only in tests and fixtures. Never read, copy or print Cory's live
plan data or database. Don't touch the live app, saved plans or versions.**

## Branch and baseline

- Create `cc/chat-phase1` from `origin/docs/chat-design` (main plus the design docs).
- Record the green baseline first: pytest count, vitest count, `make check`.
- Don't weaken or delete any test. One task per commit, in the order below.

## Tasks

1. **Draft revisions.** Add `draft_rev` to plans (Alembic migration). `PUT /api/plans/{id}/draft`
   takes `If-Match: <rev>` and returns 409 when stale. Web autosave sends it; on 409 reload the
   draft, reapply unsaved fields on other paths, and ask when the same path changed.
2. **Change log and undo.** `draft_changes` table (plan, rev, source `ui`|`chat`, ops JSON, summary,
   scenario_before JSON, created_at). `GET /api/plans/{id}/changes`, `POST /api/plans/{id}/undo`.
   Undo restores the snapshot and logs itself as a change.
3. **Event stream.** `GET /api/events` (Server-Sent Events). Publish `draft.changed` (plan, rev,
   summary, changed paths, headline deltas) and `ui.navigate`. The web listener updates the TanStack
   Query cache, highlights changed fields for a few seconds and shows "From chat: ... Undo".
4. **Command layer** `api/planner_api/assistant/`: `add_account`, `update_account`, `set_parameter`
   (an allowlist built from the Scenario model, friendly names from `labels.ts`). Validate with
   `Scenario.model_validate`. Every write returns
   `{changes: [field, before, after], rev, headline deltas}` where the deltas are net to heirs,
   ending balance, lifetime federal tax and first shortfall year. A bare contribution amount means
   per year, and the read-back says so.
5. **Engine additions** (golden tests, no change to existing results, schema version bump with a
   migration):
   - dated extra contributions per account, e.g. extra after-tax for 2027-2028 only;
   - an optional per-account fixed return override (alternative holdings are the precedent).
6. **`what_if(changes or variants)`.** Run base and variants on copies, in parallel on the existing
   pool, never writing the draft. Return deltas per variant and a suggested view spec. A "keep"
   option applies a variant as a normal, undoable change.
7. **MCP server** mounted at `/mcp` (Streamable HTTP, localhost only, bearer token from an env var
   or `secrets.json`, never in exports), plus a stdio shim. Tools: `get_summary`, `get_inputs`,
   `add_account`, `set_parameter`, `undo`, `show_tab` (publishes `ui.navigate`), `what_if`. Use
   the official `mcp` Python SDK and confirm it sends no telemetry. Add `docs/CHAT.md` with setup
   steps for Claude Desktop, Open WebUI (native MCP, Streamable HTTP) and Hermes.
8. **Version autosave setting**, off by default: when on, a confirmed chat edit also saves a
   version with an auto note.

## Out of scope

Built-in chat panel, model or speech endpoints, Focus view, Vega-Lite, Mermaid, backlog and
interview (later phases). No messaging integration ever: texting happens only through MCP clients
such as Hermes. The app must still make no outbound calls.

## Done when

From Open WebUI or Claude Desktop, against a synthetic plan:

- "add a Roth IRA with $40,000" shows in the open browser with new headline numbers, and undo
  removes it cleanly;
- `what_if` answers each of these with deltas:
  - "$100 more a year to the after-tax 401(k) for 2 years"
  - "retire 6 months later"
  - "5% vs 8% return on the traditional IRA"

## Rules for the run

- If you need an engine or API change beyond tasks 1-8, STOP and report.
- Push `cc/chat-phase1`. Don't merge or open a PR.
- Report commit hashes per task, test counts before and after, and any deviation from the design.
