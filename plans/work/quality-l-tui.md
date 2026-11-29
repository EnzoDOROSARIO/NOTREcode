# QA report — TUI, Linux (quality-l-tui)

Date 2026-11-29, 19:00–19:35 CET. Build under test: this worktree at `63c7b7f1` (`node apps/cli/build.ts --no-binaries
--no-web` → `apps/cli/dist/mao.mjs`, `dist/.source-commit 63c7b7f1d465`). Scratch home `/home/emi/qa-tui-home.ss59nu`,
scratch project `/home/emi/qa-tui-proj.EWtAiu`, no model account (screens only: no turn was run, so no tokens).
Driven in tmux 3.4, `TERM=xterm-256color`, at 80×24, 90×28 and 120×40, one live resize between them.

Isolation: `~/.maocode` untouched (mtime `Nov 29 13:09`, before the session); no `mao serve` was started on any port, so
nothing contacted the live 7340 server. The only state the session wrote is the scratch home and project, both deleted at
the end (see Limits).

The surface: the 12 screens the order names — Memory, Skills, Devices, Federation, Activity, Tasks, Mail, Drafts,
Harnesses, Config, Compute — plus Traces, Decisions, Review, Side chat and Leftovers, which the same build lists. Each was
opened from the palette (`ctrl+p`, typed filter) and from its `/slash` name, its own keys pressed once, and a refusal
provoked where the screen has one.

## Major (ranked worst first)

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1 | fresh home, `/budgets`, `/devices`, `/federation`, `/tasks`, `/traces` at 80×24 | `unknown command /budgets: type / for the` — and the slash list under the composer reads `commands 0` / `nothing matches`. No palette row either (`ctrl+p`, filter `tasks` → `runs.diffRecords`, `triggers.history`, …, no `Open Tasks`). `mao plugins list` shows why: `○ budgets`, `○ relay`, `○ task-collab`, `○ federation`, and tracing off | a screen named in the docs opens, or says its plugin is off and gives the one command that turns it on (the screen registry's own comment promises the latter: "A local install always lists it, so an off plugin still has a discoverable screen that says how to turn it on") | high | **open** — root in `apps/tui/src/app/screens/index.ts` (`availableOn`), reported not fixed |
| 2 | fresh home, `/memory` then `n`; `/drafts` then `n` | `Memory · 0` / `nothing yet` / `[/] Search  [n] Add a note  [x] Forget twice  [esc] close` — and pressing `n` produces **an identical frame** (`diff` of the two captures is empty). Same for `/drafts` + `n` | the first note and the first draft can be written on a new installation | high | **fixed — 29b91449** (both screens now list their first row); the app-level cause stays open, see #2b |
| 2b | same, on any screen whose list is empty | the cause, as far as I traced it: `apps/tui/src/app/update.ts` returns early when `row === undefined`, so a screen key whose input needs no row still does nothing while the list is empty | — | high | **open** — `apps/tui/src/app/**`, reported not fixed |
| 3 | `/skills`, `x` then `x` on `No skill yet`; `/config`, `u` then `u` on `Everything is at its default` | `! the operation output does not match the screen: SchemaError(Missing ke…` — truncated, hides the key footer it overwrites, and names no next step | the screen says there is nothing there yet and what to do | medium | **fixed — 90ee440b** |
| 4 | `/harnesses` (fresh home), `/side` (no thread open) | `! OperationFailed → Its owner grants it here: \`mao harness grant --recipient loc…` and `! OperationFailed → Open the thread first; \`mao threads list\` prints t…` | a recovery command a person can read and copy | medium | **open** — the footer is one truncated line in `apps/tui/src/app/view.ts`; the raw `OperationFailed →` tag comes before the hint |
| 5 | `/tasks` (plugin enabled), `c` on `○ no tasks published` | `tasks.claim failed` / `Expected a value with a length of at least 1` / `at ["task"] → Pass input matching the tasks.claim input Schema; tools.list shows its JSON Schema.` | "there is no task to claim: publish one first" | medium | **open** — `plugins/task-collab/src/tui/tasks.ts`; the placeholder row is claimed as if it were a task |
| 6 | type `/traces`, Enter | no completion list, and Enter runs the highlighted fuzzy row instead: an overlay titled `threads.access` with `input › {"thread":""}` | the typed name runs, or nothing runs | medium | **open** (disappears once #1 is fixed for a listed screen, but the "Enter runs a row I did not name" part stays) |
| 7 | `/skills`, `/config` (and now `/memory`, `/drafts`) on a fresh home | header reads `Skills · installed · 1`, `Config · 1`, `Memory · 1` while the screen holds nothing but its own "no … yet" row | the count counts records, not the row that says there are none | low | **open** — `apps/tui/src/app/view.ts` counts `overlay.rows.length` |

## Minor

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 8 | 80×24, fresh boot | status line `enter send · ctrl+j newline · tab focus`; at 90 and 120 it ends `· ? keys`. Same width cuts its own hint: `unknown command /budgets: type / for the` | the key that opens help survives the narrowest supported width | low | **open** |
| 9 | `/mail`, `/harnesses`, `/leftovers` on a fresh home | `nothing yet`, and nothing else | the sentence names the command or key that fills it, as Skills, Devices, Tasks, Review and Decisions already do | low | **open** — every key on those screens needs a record, so a placeholder row would be wrong; the empty sentence is the place |
| 10 | a screen open, `?` | nothing happens (the screen's own footer carries its keys) | — | low | **open**, arguably by design |

## Checked and NOT a problem

- **An overlay paints its rectangle.** The 2026-11-28 Linux session's "TUI overlays transparent" did not come back: the
  `?` keys overlay and the palette fill their box. The corner glyphs seen at the panel edge (`│──────┘` at 90×28) are
  the frame *outside* the overlay's rectangle — measured at 80×24 (overlay ends at column 77) and 90×28 (ends at 81).
- **The palette scrolls and filters.** 20 × `Down` moves `Open Plugins`/`Open Accounts` up and brings `Open Tasks` … into
  view; filter `memory` lists `Open Memory  /memory · memory.list` above the `memory.*` operations.
- **Live resize repaints.** 80×24 → 90×28 → 120×40 moves the pane split and the footer with it, no stale cells.
- **`/activity` names what it could not read**: `! trace unavailable Enable the plugin that owns trace activity, or drop it
  from…` (the tracing plugin is off on a fresh home) — a next step, not a crash.
- **A dependency refusal is actionable**: `mao plugins enable task-collab` on a home without backlog prints `error:
  task-collab needs backlog` and `hint: enable it: mao plugins enable backlog`.
- **Causality of #1, proven**: after `mao plugins enable backlog` then `mao plugins enable task-collab` (generation 3,
  `+backlog`, `+task-collab`) and a restart, `/tasks` lists 9 rows — `› /tasks  Tasks · tasks.list`, `/tasks.cancel`,
  `/tasks.claim`, … The screen was there all along; the availability filter hid it.

## What worked (do not regress)

- 13 of the 18 declared screens open from `/` and from the palette on a fresh home: `activity`, `mail`, `harnesses`,
  `config`, `profiles`, `drafts`, `leftovers`, `memory`, `decisions`, `traces`(when its plugin is on), `review`, `side`,
  `skills`.
- Every one of them renders its title with its section and count, its rows, and a footer listing exactly the keys its spec
  declares (`[/] Search  [n] Add a note  [x] Forget twice  [esc] close`), at 80×24 and 90×28.
- `?` opens the keys overlay for the focused pane in one frame (composer: `[enter] send`, `[ctrl+j] newline`, `[tab]
  focus`, `[?] keys`).
- The `!/slash` completion ranks screens above operations: `/skil` → `› /skills  Skills · skills.list`, then
  `/skills.add`, `/skills.get`, `/skills.import`, `/skills.importable`.
- `esc` closes a screen and returns the composer focus; `ctrl+l` repaints the frame without reopening anything.

## Limits

- **No turn was run.** The 12 screens are reads and screen-key writes; the order's "act once" was done with the screens'
  own keys, not with an agent turn, so nothing here covers a message, an approval or a stream in this build.
- **One host, one terminal.** WSL2 x86_64 (`emi-fixe`), tmux 3.4; not the 16-core worker, and no real ssh hop, so latency
  and a slow link are not covered.
- **Only two of the four sizes were driven per screen**: 80×24 for every screen, 90×28 and 120×40 for About half of them.
- Devices, Federation, Compute and Budgets could not be driven at all: their screens are unreachable on a fresh home
  (#1). Their plugin files were read, not driven.
- The report stays in this file rather than `.tmp/`: the work order owns `plans/work/quality-l-tui.md`.
- `.agents/skills/quality-session/references/last-sessions.md` (the session row and the next "starts at" anchor) is not
  in this order's `Own:` list; it is left for the lead. The next session should anchor at `90ee440b`.

## Fixes landed here

| Finding | Commit | Failing-first test | What changed |
| ------- | ------ | ------------------ | ------------ |
| #2 | `29b91449` | `apps/tui/test/screen-empty-create.test.ts` | `plugins/memory/src/tui/memory.ts` and `plugins/drafts/src/tui/drafts.ts` list one row naming their create key when they hold nothing, so `n` has a row to act on; `x`/`Enter` on that row answer with a sentence instead of a decode error |
| #3 | `90ee440b` | `apps/tui/test/screen-empty-refusal.test.ts` | `plugins/skills/src/tui/skills.ts` (Show, Import, Remove) answers on the `No skill yet` row with the next step; `plugins/config/src/tui/config.ts` decodes the unset row before its existing `there is no setting on this row to unset` check, so that sentence is what a reader sees |

Gates on the two commits: `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check`,
`node --run features:check`, and `pnpm exec vitest run apps/tui/test/screen-empty-create.test.ts
apps/tui/test/screen-empty-refusal.test.ts apps/tui/test/screen-memory.test.ts apps/tui/test/screen-drafts.test.ts
apps/tui/test/screen-skills.test.ts apps/tui/test/screen-config.test.ts`.

Re-driven on the running app after both commits (`dist/.source-commit 90ee440ba8ae`, same scratch home, 80×24):
`/memory` now reads `Memory · 1` / `› No note yet press n to write one`, and `n` opens `memory.note` with
`input › {"scope":"project","kind":"project","text":""}`.

## Open question I could not settle

Is the availability filter meant to hide a plugin screen whose plugin is off? `apps/tui/src/app/screens/index.ts` says a
local install always lists it "so an off plugin still has a discoverable screen that says how to turn it on", and the
running TUI does the opposite (only screens whose every operation is exposed are listed, plus the seven core ones). The
check that would decide it: print `ScreenRegistry.entries(model).map(s => s.slash)` from the running TUI's model on a home
with `task-collab` off, and compare `model.channel` with `'local'`.
