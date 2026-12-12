# MCP servers from the composer (owner round 35, item 7) — 2026-12-06

Owner: "/mcp-servers from the composer is bad in NOTREcode" (r35-img8, notrecode's slash row) against dshfiles' popover
(r35-img9). Asked to run `ask-rephrased` (round 1 without our default, round 2 with it), then `ask-council` on
dshfiles' popover vs the rephrased proposals vs a merge, and build the winner.

## What notrecode does today (private notes, never sent)

1. `/mcp-servers` (composer `/` and `+`) runs `page.settings.section` → Settings › MCP servers: the person leaves the
   conversation for a settings tab.
2. That section reads `mcp.servers.list`, reconnects one or all (`mcp.servers.refresh`) and removes one
   (`mcp.servers.remove`, confirmed). It cannot add or edit: its note says "add a server from a terminal with notre mcp
   add" (dogfood 2026-12-05 #14 flagged it).
3. Backend already there: `mcp.servers.add` (stdio command/args/env, HTTP url/headers, values may be `secret:ALIAS`,
   `replace` to edit), `mcp.servers.config` (stored config with credentials shown as references), `refresh`, `remove`,
   OAuth `login`/`loginComplete`/`logout` (the browser flow has no web callback route yet: the CLI's loopback only).
   Missing: a persisted enable/disable, a "needs sign-in" state, a registry search.

## dshfiles' popover (`~/dev/dshfiles/plugins/@dshfiles/mcp-servers/src/mcp-quick-panel.tsx`, seen)

Anchored above the composer (`bottom: calc(100% + 8px)`, left 0), `min(420px, 100vw - 24px)` wide,
`max-height: min(70vh, 36rem)`, rounded-xl, border, popover shadow. Opened by the `+` menu and `/mcp-servers`
(`ctx.commandUi.register`, rendered in DSH's `conversation.input.overlay` slot), one open state per session, the
draft untouched.

1. Header (`px-4 py-2.5`, bottom border): "MCP servers" semibold sm + "N enabled globally" xs muted; ghost ✕.
2. Search (`p-2`, bottom border): input group with a search glyph, autofocused, filters by name.
3. List (`divide-y px-3`, scrolls): per row `py-2.5 gap-3`: a 32 px muted square with a terminal (stdio) or globe
   (HTTP) glyph; name (sm medium, truncated); a status mark + "Connected · 8 registered tools" (xs muted), or "Sign
   in required"; the local helper process line when there is one; a ghost pencil (edit); Connect/Disconnect (or Sign
   in); an enable switch.
4. States: spinner while pending; "No MCP servers configured yet." / "No matching servers"; a destructive alert on a
   failed read.
5. Footer (`p-2.5`, top border): refresh icon (spinner while fetching) left; "Manage" (ghost, gear) and "Add MCP"
   (primary, plus) right. Add opens the catalog browser (provider cards with brand marks and docs links, Registry
   search from two characters, "Custom MCP" → the editor dialog); edit opens the same editor dialog.
6. Outside pointer and Escape close it.

## Round 1 (neutral need, no default) — answers as they came

Asked: the lead (session bec16f09, `dshx_comm_send`, correlation `r35-mcp-servers-composer`), GPT 6.2 Sol and
DeepSeek 4.1 Flash as fresh agents with no repository context. Question: which 2–4 products, what to copy/skip, the
usual way step by step, one idea we would not think of.

### Lead

1. Products: Claude Desktop/claude.ai connectors (composer `+` › Connectors popover with toggles, a directory to add,
   OAuth via Connect), Cursor's MCP settings (status dot, tool count, expandable tools with per-tool toggles, refresh,
   last error inline), VS Code's MCP view (start/stop/restart, Show output, gallery or guided manual add), Raycast's
   store for add/search.
2. Copy: Claude's composer popover with on/off toggles that keep the draft; Cursor's "N tools" + red dot with the first
   error line + one fix button matching the error (Reconnect / Sign in / Set secret); VS Code's gallery + guided manual
   add (transport → command/URL → env/headers → test); "Test connection" listing found tools before saving. Skip raw
   JSON as the add path, per-tool toggles in the quick surface, logs in the composer.
3. Steps: popover rows sorted failed → connected → off (dot, name, N tools, toggle, one fix when failed), footer "Add
   server…" and "Manage…"; add as a sheet with Known providers / Registry search / Manual, secrets only from the
   secret picker, Test before Add; full manager with details, per-tool toggles, scope, error with time, log, Edit,
   Remove as an alert naming what the agent loses; every action a named op shown with its CLI equivalent; phone:
   bottom sheet, 44 px rows, full-width fix button.
4. Ideas: an inline card in the thread when the agent calls a tool of an off/failed server ("github is disconnected ·
   Reconnect · Continue without"); a per-thread scope toggle with each server's tool-list token cost.

### GPT 6.2 Sol (all _recall_)

1. Products: Claude Code `/mcp` (status + OAuth inside the session), VS Code (gallery, server commands, chat tool
   picker), ChatGPT Apps (directory, account linking, selection from chat).
2. Copy: one-entry access + repair beside the server (Claude Code); searchable discovery + explicit tool availability
   (VS Code); provider-first setup + provider-hosted OAuth (ChatGPT). Skip terminal output, config-file editing as the
   normal path, hiding manual setup behind the catalog.
3. Steps: keep the draft (anchored panel at 1280, sheet at 390, draft/caret preserved); header "3 live · 18 tools";
   rows "GitHub · Connected · 8 tools", "Docs · Failed · Reconnect", "Linear · Sign-in required · Sign in"; redacted
   last error on demand; Turn off keeps config, Remove does not; add = Known providers / Search registry / Manual,
   show publisher and exact command before connecting, never auto-run a registry result, secrets only by reference,
   connect → discover tools → show what became available; quick surface = repair, on/off, Add, row Edit/Remove; full
   settings = bulk + diagnostics; Escape closes and restores focus; no hover-only actions on phone.
4. Idea: pause a server for one send ("Next message: 10 tools · GitHub paused" beside Send).

### DeepSeek 4.1 Flash (mostly _recall_)

1. Products: Claude Code (`/mcp` + `claude mcp add/list/remove`), Cursor + VS Code MCP settings, Raycast (row action
   sheet, filter-as-you-type, footer shortcut legend), Slack (composer `/` + app directory, auth returns to the view).
2. Copy: in-session slash entry + fix in place; status dot + count + row restart/auth + failure log; Raycast's ⌘K row
   action sheet and footer legend; composer-anchored popover. Skip JSON-as-add, config editing, tab navigation.
3. Steps: one operation set, three thin views (popover, phone sheet, settings) with one row component; `/mcp` or `+` →
   overlay above the input, autofocused filter, ↑↓, Enter = row's primary action, Esc closes; failed row = one error
   line + one fix, `⋯` holds edit/disable/remove, remove = confirm then undo toast; add = one sheet, provider list /
   registry / manual, secret picker, handshake before save then commit; status with "as of" times; phone full-height
   sheet with sticky footer; settings page denser with tools, logs, env/header edit, import/export.
4. Idea: measured status ("verified 12 s ago · 42 ms · 27 tools") and a composer-footer pill "3 servers · 27 tools".

### Where round 1 agrees

All three: a popover anchored on the composer that keeps the draft (a sheet on a phone); rows with a status dot, the
name, "N tools" and one fix action matching the state; a persisted on/off separate from Remove; add without a terminal
from known providers, a registry or by hand, secrets only by reference, connect and show the tools before keeping it;
the settings page as the heavier manager over the same operations. That is dshfiles' popover plus a status-sorted list,
a matching fix action and a test step.

## Round 2 (our default shown) — answers as they came

The default sent: a composer popover from a generic `thread.composer.popover` slot opened by `page.composer.popover`;
dshfiles' anatomy (header with counts, autofocused search, rows sorted failed → disconnected → connected with a 32 px
transport glyph, status line, one state action, edit pencil, persisted switch; footer refresh, Manage, Add server); a
page dialog with Known providers and Manual tabs, secrets as references, Save = add and connect, then the result; the
settings page reusing the row; registry search, browser OAuth, per-thread scope, ping, in-thread card and per-tool
toggles deferred.

### Lead

1. Phone: no pencil in the row; Edit/Remove in a row ⋯, so a row is one primary action plus the switch (44 px).
2. A Test step before Save, or Save must say when the server failed: keep the form open with the error and offer
   "Save anyway (disabled)".
3. The secret picker offers "New secret…" (the masked form), or people bounce to another page.
4. Known providers say which need sign-in and which a key, before the pick.
5. The off switch reads on the CLI (`notre mcp disable <name>` / `enable`), and its tooltip shows it.
6. Sort: off-by-you last, after connected; "disconnected" (wanted on, not connected) near the top.
7. Drops from round 1: registry search now, per-tool toggles in the quick surface, per-thread scope, the in-thread card
   (deferred, but the highest-value deferred item: record it in plans/31). Keeps: test before save, the matching fix
   button, "New secret…" in the picker.

### GPT 6.2 Sol — 8/10

1. Separate Off from Disconnected (Off rows below connected, labelled Off); a "Sign-in required" state (Claude Code
   `/mcp`) with a copyable CLI command until browser OAuth ships: Reconnect does not fix credentials. Error details
   expandable by tap or key, not hover-only.
2. "Save and connect": show the exact executable and arguments or endpoint before activation, even for known providers
   (VS Code's MCP trust); on failure "Saved · connection failed" with Retry or Edit; no separate Test that runs the
   same command.
3. Stable keyboard selection: Enter's action is visible and focus stays on the same server when a status update
   reorders rows (Raycast).
4. Drops: registry search at launch, the one-send pause. Defer browser OAuth, not auth diagnosis.

### DeepSeek 4.1 Flash — 7.5/10

1. A "Sign-in required" state with Sign in as primary (dshfiles), the CLI command meanwhile.
2. Provider cards show the exact endpoint/command and one explicit Connect; the curated list is data, not hard-wired.
3. Un-bundle the row: switch and fix inline, edit/remove behind ⋯ (Raycast's action sheet).
4. Remove + Undo toast instead of a confirm when it is recoverable (Linear).
5. "checked 12 s ago" staleness, no latency, no polling.
6. Drops: measured latency, the composer-footer pill, a footer shortcut legend, import/export in this page.

## Council (round 1): A dshfiles' popover vs B the rephrased proposals vs C the merge

Seats: Claude Opus 5.5, GPT 6.2 Sol, DeepSeek 4.1 Flash, as read-only workflow agents (the workflow hook takes a
provider and a model, not an effort: each seat ran at its route's default effort). Option C as sent: the generic
`thread.composer.popover` slot and `page.composer.popover`; dshfiles' anatomy with Connected / Failed / Sign-in
required / Disconnected / Off states sorted failed first and off last, one matching action, the switch, a ⋯ menu;
persisted `mcp.servers.enable` / `disable`; an add/edit page dialog (Known providers, Manual with `secret:` rows) whose
"Save and connect" shows the result; Remove confirmed; Settings reusing the row; deferrals in plans/31.

| Seat           | Pick            | Score for C |
| -------------- | --------------- | ----------- |
| Claude Opus    | C, with changes | 7.5/10      |
| GPT Sol        | C, with changes | 8/10        |
| DeepSeek Flash | C, with changes | 8/10        |

Why not A alone (all three): it fixes "navigates away" but adding still needs a catalog the backend lacks, its row is
too tight for 44 px at 390 px, it has no failed-first order, and its `rounded-xl` is past DSH's 8 px. Why not B alone:
right behaviour, no seam, no screens, no cut line.

Findings they agreed on, most severe first:

1. Sign-in state is the plugin's call, not the view's: no 401 parsing in the UI. `mcp.servers.list` grows an `auth`
   signal computed in `plugins/mcp` (Opus, Flash; Sol: never equate 401 with OAuth, say "Authentication failed" when
   unsure).
2. A command server's "Save and connect" crosses a trust boundary: show the exact program and arguments (or the
   endpoint) before it runs, never connect on open or on a preset pick (VS Code's MCP trust; all three).
3. Add persists before it connects: on failure say "Saved · connection failed" and keep the form with the right retry;
   on edit never write back the placeholder `secret:<KEY>` aliases `mcp.servers.config` synthesises for literals (Sol).
4. Opening from `+` or `/` must keep a non-empty selection, not only the caret (dshfiles' README admits its menu action
   deletes selected text; all three).
5. Phone: a 390 px row cannot hold glyph + name + status + action + switch + ⋯ at 44 px: wrap the repair action; Edit and
   Remove behind ⋯ (Flash, Opus).
6. The secret picker needs "New secret…" (`secrets.set`): `secrets.list` only names aliases something already
   references (Opus).
7. Disable must tear the client down and drop its tools, `list` must say `enabled`, and `add { replace }` must not
   re-enable silently (Flash).
8. Known providers barely work without browser OAuth: a follow-up, and plugin data with a generic rendering when it
   comes (Opus, Sol).

## Decision (2026-12-06)

Build C with the council's changes, in this order (Opus's cut line, which Sol and Flash's fit inside):

1. The seam — `thread.composer.popover`, `page.composer.popover { item }` — and dshfiles' popover over the existing
   operations: search, failed-first rows with a 32 px transport glyph, the status line, Reconnect, a ⋯ with Edit,
   Remove (confirmed); footer Refresh, Manage, Add. Fixes "navigates away".
2. The add/edit form (Manual: Command | URL, `secret:` rows), "Save and connect" naming what runs, the result step,
   shared by the popover and Settings › MCP servers; the terminal note goes. Fixes "cannot add".
3. `mcp.servers.enable` / `disable` with the switch and the Off state, and an `auth` signal in `mcp.servers.list`.
4. Follow-ups (plans/31): Known providers as plugin data, public registry search, browser OAuth (a callback route), the
   in-thread card when the agent calls a failed server's tool (the lead's top deferred item), "New secret…" in the
   picker, staleness, per-tool toggles, per-thread scope.

Agreed: all three seats and the lead (whose round-2 changes 1, 5 and 6 are in). Disagreed: Flash would ship Off with
the first revision; Opus and Sol put it third. Nobody kept registry search, pause-for-one-send or measured latency.
