# Talking to the retirement planner: chat, MCP and on-demand views

Design for review, Dec 24, 2026. Phase 1 is the build target; see Build plan and Decisions.

## Summary and recommendation

Build one command layer inside the planner and put two front doors on it: a local MCP server for outside tools, and a built-in chat panel whose model and speech endpoints you configure, local or cloud. Both show their answers in a live Focus view and in charts made for the question.

- **Outside tools:** Claude Desktop, Claude Code, Open WebUI and Hermes connect over MCP. Hermes adds texting and voice notes through its messaging gateway.
- **Built-in chat and voice:** a chat panel in the app talks to any OpenAI-compatible or Anthropic endpoint you set: Ollama or vLLM on your server, or a cloud model. A microphone button records in the browser and sends the audio to a speech-to-text endpoint you set, such as a local Whisper server. Both are off until you set them.
- **What-if questions:** “what if I add $100 to my after-tax 401(k) for two years” runs as a comparison on a copy of the draft, never as an edit, and answers with the deltas and a chart of the base against the change. “Keep this” turns it into a real edit.
- **Interview:** a guided chat that builds a new plan by asking one question at a time, following the wizard’s six steps, with the plan filling in on screen as you answer. Every page then has a tool, so the whole app can be driven by chat.
- **Changes:** every chat edit goes to the draft, never straight to a saved version, with a revision number, a change log and one-step undo. The projection reruns at once (about 150 ms cold, 4 ms cached).
- **Special view:** a Focus pane shows exactly what was asked: a number, a table, the app’s own charts in compare mode, a new chart, or a jump to an existing tab. The chat names fields; the server supplies engine numbers, so every figure keeps its “show the math” trail.
- **On-demand visuals:** Vega-Lite for charts and Mermaid for flows and timelines, both bundled and checked before drawing. d3 is for views you decide to build properly.
- **Backlog:** a request the app can’t show is stored in the app’s own database with your words, what was shown instead and how often it was asked.

Build first: draft revisions with undo, the change event stream to the browser, the `what_if` tool and an MCP server with six other tools. That slice answers your what-if questions from Claude Desktop or Open WebUI on day one, and the built-in chat panel follows on the same command layer. Two of your three example questions need small engine additions first; see What-if questions.

## How the app works today

The app already has most of what chat needs: a server-side draft, a fast cached projection and deep links to every tab. Read from main at commit 49ff790 (Dec 11, 2026).

| Part | Today | What it means for chat |
| --- | --- | --- |
| Plans and versions | A plan holds immutable versions plus one draft (`PUT /api/plans/{id}/draft`) | Chat edits belong in the draft; saving a version stays a deliberate act |
| Draft autosave | The browser keeps the scenario in React state and saves the whole draft after a short delay | A chat edit would be overwritten by the next browser autosave, since there is no revision check |
| Scenario model | One Pydantic `Scenario` (people, accounts, spending, strategy, law, locations, properties, market, estate) | Chat writes can be validated by the same model, with the same error paths the UI shows |
| Projection | `POST /api/projection/run` with a cache keyed on the scenario hash; about 151 ms cold, 4 ms cached | Results can follow every edit without a run button |
| Long jobs | Optimizer, Monte Carlo and Recommend run as jobs that are polled | Chat starts a job and the view fills in when it finishes |
| Results | Year rows and a summary, each with a `trace` of the rules that fired | A view spec can name fields; the server supplies the numbers and their math |
| Navigation | Hash routes `?in=` and `?out=` open any input or output tab | Many “show me” requests are a jump to an existing tab, not a new chart |
| Frontend | React, TypeScript, TanStack Query, Recharts | The Focus view and push updates fit the existing query cache |
| AI precedent | The location kit builds a prompt for an outside AI, and `location_check.py` checks the reply | Same principle: the AI works outside, the app validates everything it gets back |

Three things are missing: a revision number on the draft, a way for the server to tell an open browser that something changed, and a log of changes that undo can use.

## Ways to talk to the app

Use both front doors: MCP for the tools you already use, and a built-in chat panel with endpoints you configure. They share one command layer, so a question gets the same answer whichever way you ask it.

| Option | How you’d use it | Data leaves the server | Effort | Verdict |
| --- | --- | --- | --- | --- |
| MCP server in the app | Claude Desktop, Claude Code or Hermes call tools on `localhost` | Only to the model behind that client | Medium | Phase 1 |
| Open WebUI | Add the planner under Admin Settings, Integrations; native MCP since v0.6.31, Streamable HTTP only, which `/mcp` speaks | Only if Open WebUI uses a cloud model | Config only | Phase 1 |
| Built-in chat panel | A chat drawer in the planner; the app calls the model endpoint you set, with tool use | Only if you point it at a cloud endpoint | Medium | Phase 2 |
| Built-in voice | A microphone button records in the browser; the app sends the audio to your speech-to-text endpoint, and optionally reads answers aloud through a text-to-speech endpoint | Only if the speech endpoint is in the cloud | Low once the panel exists | Phase 2 |
| Texting and voice notes through Hermes | Hermes’s gateway takes Signal, Telegram, WhatsApp or SMS and calls the MCP tools | Through the chat service and Hermes’s model | Config only | Phase 3 |
| MCP Apps | A tool returns a `ui://` view that Claude, VS Code or ChatGPT draws inside the chat | No | Low once Focus exists | Phase 3 |
| Browser speech API | The browser’s built-in dictation | Yes: Chrome sends audio to Google | Low | Skip, use your own speech endpoint instead |
| Remote connector in claude.ai or the Claude phone app | A public HTTPS MCP endpoint with sign-in | Needs the app reachable from the internet | High | Not now |

The built-in panel needs one change to CLAUDE.md: an exception, like the update check’s, for model and speech endpoints that you configure. With nothing set, the app still makes no outbound calls. With a cloud endpoint set, your plan figures go to that provider while you chat, and the panel says so in its header.

## Model and speech endpoints

A new Assistant settings page holds one entry per job, each with a provider, base URL, model and key, so you can mix a local speech model with a cloud chat model or the other way round.

| Job | Protocol | Local examples | Cloud examples |
| --- | --- | --- | --- |
| Chat with tools | OpenAI-compatible `/v1/chat/completions` with tool calls, or the Anthropic Messages API | Ollama, vLLM, LM Studio, llama.cpp server | Claude, OpenAI, OpenRouter |
| Quick replies (optional) | Same as chat | A small local model | A fast cloud model |
| Speech to text | OpenAI-compatible `/v1/audio/transcriptions` | faster-whisper or whisper.cpp servers | Any provider with that endpoint |
| Text to speech (optional) | OpenAI-compatible `/v1/audio/speech` | Piper or Kokoro behind a compatible server | Any provider with that endpoint |

- **Keys:** stored in a separate `secrets.json` next to `planner.db`, or read from environment variables. They are never written to plan exports or versions, and the settings page shows only the last four characters.
- **Test button:** each entry has a Test that sends one short request and shows the reply time, so you see the speed of a model before using it.
- **Where calls go:** the browser never calls a model directly; the planner’s server does, so keys stay on the server and never reach the page.
- **Quick replies:** when set, simple questions (a single number, a jump to a tab) go to the small model and anything that edits the plan or asks a what-if goes to the main one.

## Performance

The engine answers in about 150 ms, so nearly all the wait is the model; the design keeps model calls few, short and streamed.

- **The engine does the math, not the model.** Tools return computed deltas and a ready view spec, so the model never adds up year tables. This also lets a small local model answer well.
- **Small tool replies.** A write or what-if returns the headline numbers and the changed fields, a few hundred tokens, not the year-by-year result. Year detail goes to the Focus view, not into the conversation.
- **One round trip for a what-if.** `what_if` takes the change, runs base and variant, picks the chart and pushes it to Focus in one call. The model then writes two sentences.
- **Parallel variants.** A sweep such as 5, 6, 7 and 8 percent runs on the existing worker pool, so four variants cost about one projection’s wall time on a multi-core host.
- **Warm cache.** The base run is almost always cached already, at about 4 ms.
- **Streaming.** Chat text streams token by token, the chart appears as soon as the tool returns, and with text to speech the first sentence is spoken while the rest is generated.
- **Stable prompt prefix.** Tool definitions and the field registry sit at the start of every request in a fixed order, so providers with prompt caching (Anthropic, and llama.cpp’s prompt cache locally) reuse them instead of reprocessing them each turn.
- **Speech.** Audio is sent once when you stop talking; a local Whisper model on your server avoids an upload to the cloud.

Target for a what-if asked by voice: the chart in Focus before the spoken answer finishes its first sentence.

## Tool surface

The MCP server is a thin wrapper over a new `planner_api/assistant/` command layer, so a later in-app chat panel calls the same code. Tools are small and typed; none replaces the whole scenario.

| Group | Tools | Notes |
| --- | --- | --- |
| Read | `list_plans`, `get_summary`, `get_inputs(path)`, `get_results(fields, years)`, `explain(field, year)`, `list_strategies` | `explain` returns the row’s trace in plain words, the same math the UI shows |
| Write | `add_account`, `update_account`, `remove_account`, `set_parameter(path, value)`, `apply_strategy_preset`, `set_location_timeline`, `add_one_off_spending` | `set_parameter` takes only paths on an allowlist built from the Scenario model, with friendly names from `labels.ts` |
| Run | `compare(a, b)`, `start_job(kind)`, `get_job(id)` | Projection reruns by itself after each write; Monte Carlo, optimizer and Recommend stay async jobs |
| History | `list_changes`, `undo`, `save_version(note)`, `discard_draft` | `save_version` and `discard_draft` are the only tools that touch versions |
| View | `show_tab(tab)`, `show_view(spec)`, `request_view(description)`, `list_backlog` | See the Focus view and Backlog sections |

Resources the server publishes so the model doesn’t guess: the scenario schema, the field registry (every result field with its label, unit and basis), the strategy glossary from `strategyGlossaryData.ts`, and the current plan’s account list with ids.

Every write answers with the same shape: what changed (field, before, after), the new draft revision, and the headline deltas the Overview shows (net to heirs, ending balance, lifetime federal tax, first shortfall year). That reply is what the chat reads back to you, so a misheard “forty thousand” is caught on the spot.

Removing an account, discarding the draft and overwriting a change you made in the browser in the last minute need a second call with `confirm: true`. MCP clients also ask you before a tool runs, unless you allow it.

## What-if questions

A what-if never edits the plan: `what_if(changes)` runs the draft and one or more variants side by side and answers with the deltas and a chart that fits the question.

The tool takes the same edit operations as the write tools, applied to copies. It returns, for each variant, the change in net to heirs, ending balance, lifetime federal tax, cliff years and first shortfall year, plus a Focus view chosen from the subject of the change. Before running, it states its reading of the question (“$100 a month, so $1,200 a year, in 2027 and 2028”), so an ambiguous ask is caught. “Keep this” applies the variant to the draft as an ordinary, undoable edit.

| Your question | Edit it becomes | Today |
| --- | --- | --- |
| How much impact if I add another $100 to my after-tax 401(k) for the next 2 years? | Raise the account’s after-tax contribution for 2027 and 2028 only | Needs an engine addition: a contribution has one amount with an end year, so a temporary extra amount can’t be expressed yet. Add a list of dated extra contributions per account |
| What about working an extra 6 months before retiring? | Move `retirement_date` 6 months later | Works now: the date is a full date, and contributions are cut pro rata in the retirement year |
| Show the difference between 5 and 8 percent returns on my traditional IRA | Two variants with a fixed return on that account | Needs an engine addition: returns are set per asset class for the whole plan, not per account. Add an optional return override on an account, as alternative holdings already have their own return |

The chart is picked by what the change touches, and uses the app’s own Recharts components in a compare mode (base in grey, variant in the accent colour, a delta line under it):

- **One account changed:** that account’s balance by year, then the household total.
- **Retirement or claiming date:** total balance, spending covered and Social Security by year, with the shortfall years marked.
- **Returns:** that account’s balance by year, one line per return, and its RMDs and their tax.
- **Anything touching income:** federal tax and MAGI by year against the cliff lines, from the existing Cliffs chart.

If you then ask “also show it after tax” or “only through 2040”, the chat adjusts the same view spec instead of starting over.

## Interview and full chat control

An interview builds a new plan through conversation, following the wizard’s six steps: About you, Accounts, Income and Social Security, Spending, Assumptions, and Review and create.

- **One question at a time,** with a sensible default offered (“Most people use 2.5% inflation; keep that?”). Answers write to a new plan’s draft as you go, and the matching input tab fills in on screen.
- **Paste or upload instead of typing:** a statement’s balances or an SSA benefit estimate can be read by the model and shown back as a list for you to confirm before anything is written.
- **Gaps stay visible:** anything skipped is listed at the end and in the Issues panel, never guessed.
- **The first report:** at Review the interview runs the projection, opens the Overview in Focus, explains the three headline numbers in a sentence each, and offers to save version 1.
- **Resumable:** the interview’s position is stored with the draft, so you can stop and continue later, from the panel or from another MCP client.

The same script ships two ways: as an MCP prompt, `plan_interview`, that Claude Desktop and Open WebUI list as a starting option, and as the built-in panel’s “Start a new plan” button.

To drive the whole app by chat, each page gets tools on the command layer:

| Page | Tools |
| --- | --- |
| Inputs tabs | the write tools, `get_inputs` |
| Overview, Projection, Waterfall | `get_summary`, `get_results`, `explain`, `show_tab` |
| Withdrawals and strategy | `list_strategies`, `apply_strategy_preset`, `set_parameter` on strategy paths |
| Roth and optimizer, Levers, Recommendations | `start_job` with kind `optimize`, `levers` or `recommend`; `get_job`; `apply_job_result` |
| Monte Carlo | `start_job` with kind `simulate`, `get_job` |
| Comparison (its location timelines mode included) | `compare`, `what_if` |
| Locations library | `list_locations`, `get_location_kit`, `check_location` |
| Plans and history | `list_plans`, `create_plan`, `save_version`, `list_versions`, `restore_version`, `diff_versions` |

Applying an optimizer or recommendation result creates a version today; through chat it lands in the draft first, so it can be undone like any other change.

## How a change shows up at once

A chat edit becomes a new draft revision, the projection reruns, and the server pushes an event that the open browser applies in under half a second.

```mermaid
flowchart LR
  C["Claude or Open WebUI<br/>MCP clients"] --> M
  H["Hermes<br/>texts and voice notes"] --> M
  P["Built-in chat panel<br/>your model endpoint"] --> L
  subgraph S["Planner container on localhost"]
    M["MCP server at /mcp<br/>token, tool approval"] --> L["Command layer<br/>validate with Scenario"]
    L --> D["Draft and change log<br/>draft_rev, undo snapshots"]
    D --> E["Projection engine<br/>cached, about 150 ms cold"]
    E --> V["Event stream<br/>GET /api/events (SSE)"]
  end
  V --> B["Browser<br/>Focus view, changed fields highlighted, undo"]
  B -- "autosave, If-Match" --> D
```

The draft is the one place both the chat and the browser write, and the event stream is how the browser hears about a chat edit. The built-in chat panel takes the same path: the planner’s server calls your model, and the model’s tool calls enter the command layer like an MCP client’s.

1. The tool call reaches the command layer, which applies the edit to a copy of the current draft and validates it with `Scenario.model_validate`. Errors come back with the same field paths the Issues panel uses.
2. The draft is stored with `draft_rev + 1`, and a row goes into a new `draft_changes` table: revision, source (`ui` or `chat`), the edit, a one-line summary and the full scenario before the edit. Scenarios are a few kilobytes, so a full snapshot per revision keeps undo trivial.
3. The projection runs through the existing cache (about 150 ms cold on the benchmark plan).
4. The server publishes `draft.changed` (plan, revision, summary, changed paths, headline deltas) on a new Server-Sent Events stream, `GET /api/events`. SSE is one-way, works through the existing FastAPI app and needs no new library in the browser.
5. The open browser takes the new draft into its state, refetches the result, highlights the changed fields for a few seconds and shows a line such as “From chat: added a Roth IRA, $40,000. Undo”.

Two rules keep the browser and chat from overwriting each other. `PUT /draft` gets an `If-Match: <rev>` header; a stale autosave gets 409 and the browser reloads the draft instead of saving over it. If you were typing in a field when the chat edit landed, the browser reapplies your unsaved fields on top of the new draft when they touch different paths, and asks which to keep when they touch the same one.

Undo restores the snapshot stored with the change and logs the undo as its own change, so it can itself be undone. A chat session never saves a version on its own; you say “save this as a version” or press Save.

## The Focus view

The special view is a Focus pane, opened at `#out=focus`, that draws whatever the last `show_view` asked for; the chat describes the view and the server supplies the numbers.

The chat never sends figures. It sends a view spec that names fields from the field registry, and the server binds them to the current projection. So a chart in Focus can’t disagree with the Projection tab, and clicking a value opens its math like everywhere else.

```json
{
  "title": "Roth conversions vs the 250% ACA cap, 2027 to 2034",
  "kind": "chart",
  "data": {"source": "years", "fields": ["year", "agi", "conversions", "threshold:aca_target"], "years": [2027, 2034]},
  "render": {"vegalite": {"mark": "bar", "encoding": {"x": {"field": "year"}, "y": {"field": "conversions"}}}},
  "highlight": {"years": [2029]}
}
```

Five kinds cover most asks, tried in this order:

1. **Existing tab:** the request matches a built view, so Focus opens that tab with the asked-for year or field highlighted (“show me the cliffs for 2029”).
2. **Metric:** one or a few numbers with their deltas since the last change (“what’s net to heirs now?”).
3. **Table:** chosen fields by year or by account, using the existing table styles.
4. **Chart:** a Vega-Lite spec over the bound data.
5. **Diagram:** Mermaid text for flows, orders and timelines.

Focus keeps the last 20 views as a strip you can step back through, and any view can be pinned. A pinned view is saved with the plan, reruns against the current draft whenever it changes, and shows on the Overview. A view whose fields no longer exist after an engine change shows which field is missing instead of a blank chart.

If no browser is open, `show_view` returns the same data as a compact table the chat can read back, and over texting it can return a PNG rendered on the server (Phase 3, through the same Vega-Lite spec).

## On-demand visuals

Use Vega-Lite for charts and Mermaid for diagrams, because both are data the app can check before drawing; generated d3 would be code the app has to run.

| Tool | Use it for | Why | Guardrails |
| --- | --- | --- | --- |
| Vega-Lite | Bars, lines, areas, scatter, heatmaps of any registry field | Declarative JSON, validated against its schema; covers most “plot X against Y” asks | Bundled through npm (no CDN); rendered with `vega-interpreter` so no `eval` runs; data only from the server’s binding, at most 5,000 rows |
| Mermaid | Location timeline, withdrawal order, conversion ladder, decision flow, Gantt of life events | Text the model writes well; good for order and dependency | Bundled; `securityLevel: "strict"`; no links or HTML labels; size limit on the text |
| Recharts | The app’s built views | Already the house chart library | Unchanged |
| d3 | Views promoted from the backlog into real pages | Full control for one-off shapes like a cliff map or a fan of paths | Written in the repo by Claude Code and reviewed, never generated at chat time |

The server checks every spec before it is pushed: schema-valid, only registry fields, no external URLs or `data.url`, and a size cap. A spec that fails is not shown; the chat gets the reason and can retry once, and if it still fails the request goes to the backlog.

Vega and Mermaid are both large libraries, so split them into their own chunks and load them only when Focus first draws a chart or diagram.

## View backlog

Every request the app can’t answer with a built view becomes a row in a `view_requests` table in `planner.db`, so it is backed up and exported with your plans.

A row is created when the chat calls `request_view`, when `show_view` falls back to an ad-hoc chart or diagram, or when a spec fails validation twice.

| Field | Holds |
| --- | --- |
| Asked | Your words, as the chat received them |
| Interpreted | The view spec the chat tried, if any |
| Shown instead | Existing tab, ad-hoc chart, ad-hoc diagram, table only, or nothing |
| Times asked | Count of matching requests; a repeat raises the count instead of adding a row |
| Plan and date | The plan in use and when it was first and last asked |
| Status | New, Planned, Built or Declined, set by you |
| Notes | Your notes, and the commit that built it |

Repeats are matched on the spec’s field list and kind, then on normalized wording, so “show conversions vs the cap” and “Roth conversions against the ACA limit” land on one row.

A Backlog page under Version history lists rows by times asked, lets you set status, and exports selected rows as Markdown. Each export carries the spec and a sample of the bound data, which is a ready brief for Claude Code to build the view with Recharts or d3. The app itself never opens GitHub issues, since that would be a network call; Claude Code or Hermes can file them from the export when you ask.

An ad-hoc view you pin, or one asked three or more times, is flagged as a build candidate.

## Build plan

Four phases, each usable on its own; Phase 1 comes first because the panel, the interview and texting all sit on its command layer and change stream.

| Phase | Builds | Done when |
| --- | --- | --- |
| 1. Chat edits and what-ifs | `draft_rev` and `If-Match` on the draft; `draft_changes` table and undo; `GET /api/events` (SSE) and the browser listener; command layer; MCP server at `/mcp` (Streamable HTTP, localhost, bearer token) plus a stdio shim; tools `get_summary`, `get_inputs`, `add_account`, `set_parameter`, `undo`, `show_tab`, `what_if`; engine additions for dated extra contributions and a per-account return override | From Open WebUI or Claude Desktop, your three example questions each answer with deltas, and “add a Roth IRA with $40,000” appears in the open browser and undoes cleanly |
| 2. Built-in chat, voice and Focus | Assistant settings with model and speech endpoints and Test buttons; chat drawer with streaming and the microphone button; field registry; Focus view with compare-mode app charts, Vega-Lite and Mermaid; spec validation; backlog table and page | You ask by voice in the app, through a local Whisper server and a local model, and the compare chart shows in Focus while the answer is spoken |
| 3. Interview and full coverage | `plan_interview` prompt and the panel’s “Start a new plan”; tools for every page in the coverage table; job results landing in the draft | A new plan goes from empty to a saved version 1 by chat alone |
| 4. Texting and in-chat views | Hermes on the MCP server with a messaging app and voice notes; server-side PNG of a Focus view; MCP Apps view for Claude Desktop | A texted question gets the headline answer and a chart image back |

Tests follow the repo’s rules: synthetic scenarios only, a golden test that each tool’s edit equals the same edit made through the UI’s draft, boundary tests for the 409 path, and a validator test for every rejected spec shape.

## Risks

The main risk is a wrong edit you don’t notice, which the draft-only rule, the read-back of every change and one-step undo are there to catch.

- **Misheard or misread edits:** voice turns “fourteen” into “forty”. Every write reads back field, before and after; nothing reaches a saved version without your word.
- **No auth in the app today:** it relies on listening only on 127.0.0.1. The MCP endpoint needs a bearer token anyway, because Hermes may run in another container on the same host and anything that can reach the port could edit plans.
- **Privacy:** while you chat, plan figures go to the model provider, and over texting to the messaging service too. Signal keeps messages end-to-end encrypted; Telegram’s normal chats do not.
- **Text from outside reaching the tools:** if Hermes also reads mail or web pages, a message could try to steer it into editing the plan. Keep destructive tools behind `confirm`, and let Hermes use the planner tools only from your own chat with it.
- **Scope creep in `set_parameter`:** an open “set any path” tool can break invariants the UI protects. The allowlist and full model validation are the guard; widen it field by field.
- **Small local models and tools:** small models pick the wrong tool or invent arguments more often. The read-back of every edit catches it, a Test suite of saved example questions shows how a model does before you switch to it, and the quick-reply model never gets write tools.
- **Engine additions for what-ifs:** dated extra contributions and a per-account return change the model, so they follow the repo’s rules: golden tests, and no change to existing results.

## Decisions (Cory, Dec 24, 2026)

Cory's answers to the open questions, in Cory's words, with what they mean for the build:

| Question | Cory's answer | For the build |
| --- | --- | --- |
| Where do local models run? | "my instance uses Olares router for local" | Endpoints are a base URL plus model and key; the local default points at the Olares-routed model endpoint. No model is bundled. |
| Is "$100" for a contribution per month or per year? | "per year" | `what_if` and the write tools read a bare contribution amount as yearly, and the read-back says so. |
| Should a chat ever save a version by itself? | "yes we should have ability to turn on autosave" | Add a setting, off by default: when on, a confirmed chat edit also saves a version with an auto note. |
| Which chat app for texting? | "not build in. Only when used through orchestrators like Hermes that can use mcp" | No messaging integration in the app. Texting and voice notes happen only through MCP orchestrators such as Hermes. |

## Sources

- [CLAUDE.md](https://github.com/coryisakson/RetirementPlanner/blob/main/CLAUDE.md), [README](https://github.com/coryisakson/RetirementPlanner/blob/main/README.md) and [docs/PERFORMANCE.md](https://github.com/coryisakson/RetirementPlanner/blob/main/docs/PERFORMANCE.md) in the planner repo, read at commit 49ff790
- [MCP Apps announcement](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/), Model Context Protocol blog, Jan 26, 2026
- [Open WebUI MCP docs](https://docs.openwebui.com/features/extensibility/mcp.md): native MCP from v0.6.31, Streamable HTTP only
- [Hermes Agent docs index](https://hermes-agent.nousresearch.com/docs/llms.txt): MCP, messaging gateway and voice mode
