# QA report — TUI, Linux (quality-p-tui)

Date 2026-11-30, 01:45–02:20 CET. Build under test: this worktree at `6ad23115` (`node apps/cli/build.ts --no-binaries
--no-web` → `apps/cli/dist/mao.mjs`, `dist/.source-commit 6ad23115af4d`), re-built at `9bd9430dd88e` for the two fixes.
Scratch homes `/home/astahmer/qa-tui-home.tOANeK` and `/home/astahmer/qa-tui-home2.kts0C0` (a second one for the fixed
build), scratch project `/home/astahmer/qa-tui-proj.q8XSR5`, no model account: no turn was run and no token was spent.
Driven in tmux 3.7c, `TERM=xterm-256color`, at 80×24, 90×28 and 120×40, with one live resize chain (80 → 90 → 120 → 80).

Isolation: no drive in this session read or wrote `~/.maocode` — every `mao` call, every tmux pane and both scratch homes
carried their own `MAOCODE_HOME` — and `pgrep -af 'mao.mjs serve'` matched no server, so nothing contacted the live 7340
one. One caveat, recorded rather than glossed: the live home's `data/`, `cache/cli-commands` and `leftovers/` mtimes moved
at 01:50–01:52, the window of a bundle build. Its `leftovers/owners.json` names
`/tmp/maocode-verify-nGHfPR` ("scratch instance … dev process group 2656022"), another executor's verification instance,
so the writes belong to build tooling or a sibling session on this machine and not to this one. Every tmux session
started here was killed at the end (`qa-p29-tui`, `qa-p29-src`, `qa-p29-verify`), never by pattern; the scratch homes and
the scratch project are deleted.

The surface: the nine core screens and the 24 plugin screens the same build lists, opened from `/slash` and from the
palette (`ctrl+p`), their own keys pressed once, and one refusal provoked where a screen has one.

## Blockers

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1 | fresh home, `mao tui`, `/drops`, `/queue`, `/backlog`, `/devices`, `/federation`, `/budgets`, `/compute`, `/tasks` (also `ctrl+p` + `budgets`) | `commands 0` / `nothing matches`, then `unknown command /budgets: type / for the`. The palette has no `Open Budgets` row either. | a screen the same install lists opens, or says its plugin is off and gives the one command that turns it on (the registry's own comment promises the latter) | **blocker** (8 of 24 plugin screens are unreachable on a fresh install) | **open — root found this session, `apps/tui/src/app/**`, reported not fixed** |

**Root of #1, measured, not guessed.** `mao tui` does not boot an in-process kernel: it runs the thin client
(`cli.ts`'s `runThinTui`), which connects to this installation's own daemon and passes `place: 'local'` while the
connection's `channel` stays `'remote'` (`TuiOptions.place`: "the transport is remote, the server is not"). The screen
registry gates on the transport instead of the place:

```
apps/tui/src/app/screens/index.ts:30
  model.channel === 'local' || operations.every(operation => (model.tools ?? []).some(tool => tool.operation === operation))
```

A one-line temporary `console.error` in `apps/tui/src/runtime.ts` (reverted before the first commit, whole-file
`git checkout`) printed `DIAG channel=remote place=local` for a plain `mao tui`. The same build driven through its
standalone entry (`node apps/tui/src/main.ts`, `localConnection`, channel `local`) lists the screen: `commands 1` /
`› /budgets Budgets · budgets.status`; an in-process `runTui` over `localConnection` does too
(`apps/tui/test/screens-registry.test.ts` asserts exactly that for `channel: 'local'`). So the registry, the generated
`contributedScreens` (24 rows, all present in the bundle) and the slash ranking are correct — the gate reads the wrong
field. The fix is `model.place === 'local'` in that one predicate (and in `screens/portals.ts:52`, `screens/team.ts:66`,
which repeat it), or passing `channel: 'local'` from the thin client. Both are `apps/tui/src/app/**`: reported.

Follow-on of the same field, by source only (no thread was opened, so untested): `portals` and `team` are `when:
model.selected !== null && (channel === 'local' || op exposed)`, so on a fresh install they stay hidden even with a
thread open, for the same reason.

## Major

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 2 | fresh home, `/triggers`, `⏎` (also `e` `e`, `f` `f`, `x` `x`) at 120×40 to read it whole | `! the operation output does not match the screen: SchemaError(Missing key  at ["id"])` — the line replaces the key footer, and at 80×24 it is cut after `SchemaError(Missing …` | a new installation's screen whose only row says how to make a trigger answers each key with what to do | high | **fixed — `5676129b`**, `apps/tui/test/screen-triggers-empty.test.ts`; verified on the running app: `! there is no trigger here yet: \`mao triggers create <name>\` names one` |
| 3 | `/tasks` (backlog + task-collab enabled), `c` on `○ no tasks published` | `tasks.claim failed` / `Expected a value with a length of at least 1` / `at ["task"] → Pass input matching the tasks.claim input Schema; tools.list shows its JSON Schema.` | there is no task to claim: publish one first | high | **fixed — `9bd9430d`**, `apps/tui/test/screen-tasks-empty-claim.test.ts`; verified live: `! nothing is published here yet: \`mao tool tasks.publish item=<id>\` turns a backlog item into a task` |
| 4 | `/skills` on this host | `Skills · 0` / `nothing yet` / `! OperationFailed → Check the folders under \`~/.claude\`, \`~/.codex\`, \`…` — and `mao skills importable` says it whole: `error: the skill folders of the other harnesses could not be read: BadResource: FileSystem.access (/home/astahmer/.claude/skills/synced/04c8d24a…/manifest.json/SKILL.md)`. One unreadable folder under `~/.claude` fails the whole scan, so `also` (skills.importable) errors and the screen loses the `No skill yet` row `90ee440b` added | one broken foreign skill folder is skipped, and the screens that read them still list what this installation holds | high | **open** — the operation (`skills.importable`, `plugins/skills/src/**`, outside this order's `Own:`) is the cause and fails on the CLI too; the TUI's second failure is that an `also` error empties `rows` (`apps/tui/src/app/**`) |
| 5 | type `/traces`, `⏎` | the list shows `commands 2` with `› /threads.access  Who may do what on a thread: …` and `Enter` opens an overlay titled `threads.access` with `input › {"thread":""}` | the name I typed runs, or nothing runs | high | **open** (from session L, #6): `allRows` gives the typed name no row, so Enter runs whatever the ranking put first; the exact-name path (`Slash.parse`) never gets a chance. `apps/tui/src/app/slash.ts` + `fuzzy.ts`, reported |
| 6 | `/harnesses` (fresh home), `/side` (no thread open) | `! OperationFailed → Its owner grants it here: \`mao harness grant --rec…` and `! OperationFailed → Open the thread first; \`mao threads list\` prints t…` | a recovery command a person can read and copy | medium | **open** (from session L, #4): the raw `OperationFailed →` tag comes first and the hint is one truncated line (`apps/tui/src/app/view.ts`), reported |
| 7 | `/goals`, `p` on `Goals · 0` / `nothing yet` | identical frame; the footer still promises `[p] Pause  [u] Resume  [i] Progress` | a key the footer offers does something, or the footer stops offering it | medium | **open** (session L, #2b): `apps/tui/src/app/update.ts` returns early when `row === undefined`; `plugins/goals/src/tui/goals.ts` lists no row to act on, so the plugin half could be fixed here and was not — the app-level cause would still swallow `p` on any screen whose list is empty |

## Minor

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 8 | 80×24, fresh boot and every screen | status line `enter send · ctrl+j newline · tab focus` (no `? keys`, which appears at 90 and 120); `unknown command /budgets: type / for the` (the exit is cut); `esc close · ↑↓ move · ⏎ History · e Enable twice` | the key that opens help, and the notice's own exit, survive the narrowest supported width | low | **open** (session L, #8) |
| 9 | 90×28 and 120×40, every screen | `90×28`: `! the operation output does not match the screen: SchemaError(Missing key  at ["…`; `120×40`: the same line whole, `! … SchemaError(Missing key  at ["id"])`, taking the footer's place | an error that names the whole cause and keeps the keys visible under it | low | **open** — `apps/tui/src/app/view.ts` draws the answer where the footer goes; the message is a second finding (a screen decoding a row it never had, see #2) |
| 10 | `/memory`, `/drafts`, `/config`, `/triggers`, `/tasks`, `/decisions` on a fresh home | headers read `Memory · 1`, `Drafts · 1`, `Config · 1`, `Triggers · enabled · 1`, `Tasks · 1`, `Decisions · deny · 1` while the list holds only the row that says there is nothing | the count counts records, not the row that says there are none | low | **open** (session L, #7): `overlay.rows.length` in `apps/tui/src/app/view.ts` |
| 11 | `/mail`, `/leftovers`, `/goals`, `/harnesses` (fresh home) | `nothing yet`, and nothing else | the sentence names the command or key that fills it, as Skills, Devices, Tasks, Review and Decisions do | low | **open** (session L, #9) |
| 12 | a screen open, `?` | nothing happens; the frame is identical and the screen's own footer carries its keys | — | low | **open**, arguably by design (session L, #10, re-driven) |
| 13 | `/watchtower` at 80×24 | rows read `DSH   never scanned · stale · 0 new com…` — 10 harnesses, every detail cut at the same place | the row says enough at 80 to choose one | low | **open** — a `summary`-first detail would fit; `plugins/watchtower/src/tui/watchtower.ts` orders it the other way |

## Screens landed since 2026-11-29 19:35 that were driven

`/triggers`, `/goals`, `/watchtower`, `/queue`, `/drops`, `/backlog` (the last three unreachable, #1), `/activity`,
`/review`, `/decisions`, `/tasks` (after `mao plugins enable backlog` then `mao plugins enable task-collab`, generation 3,
restart). P23–P25 (TUI parity on vibe-mac) have not landed on `main@origin` at this revision: no `maocode.tui` row
exists for the screens those orders add, so nothing to drive. N10–N18's screens are the ones above; the prompt history
(`Ctrl+R`) is in the composer and was not driven (no thread, no turn).

- `/watchtower` lists its sources on a fresh home (`Watchtower · 10`-ish rows, each `never scanned`), and the screen is
  reachable from `/watchtower` and the palette: the ordering `tooling/watchtower` promises holds for a plugin whose
  plugin is on.
- `/activity` names what it could not read: `! trace unavailable Enable the plugin that owns trace activity, or dr…` —
  the fresh home has tracing off, and the screen still lists the plugin-set events from this session's own installs.
- `/review` `d` on `no workspace` answers in a full overlay (`reviews.threadDiff`, `no workspace / This thread has no
  workspace yet: create one with \`mao workspaces create --thread <thread> --project <path>\``): the operation refuses an
  empty input with a sentence, unlike the two screens fixed here. That is the shape to copy.

## Checked and NOT a problem

- **The registry is right; only its gate is wrong.** `ScreenRegistry.entries({channel:'local', tools: []})` from source
  returns all 33 screens (`health … watchtower`), and the bundle's generated list holds all 24 plugin rows
  (`chunks/src-DhoQa83o.mjs`): `screen:`activity`` … `screen:`watchtower``.
- **§5 re-checks that pass** (same build, scratch home): `mao plugins install docs/guide/hello-plugin` untrusted
  (`installed hello 1.0.0 (sha256-cf13eff26b53…)`, `generation 3: +hello`), `plugins disable` → `enable` → `info`
  (`● Hello (hello) 1.0.0`, `status enabled`), `mao --help` in an empty directory lists `approve`, `doctor`, `profiles`,
  `mao doctor` exits 1 on `fail tools / pnpm 12.9.0 is below 12.23.0` (the host's pnpm, not the product) and
  `mao setup </dev/null` exits 1 with `setup is not complete: 2 required steps left`.
- **An overlay paints its rectangle and the frame never shows through.** `?` at 80×24 fills its box, and the separators
  at columns 23 and 79 are the panes outside the overlay's rectangle, as measured in session L.
- **Live resize repaints.** 80×24 → 90×28 → 120×40 → 80 at 90 and 120 redraws the pane split, the overlay's
  rectangle and the footer with no stale cells.
- **The `/` list ranks a screen above the operations it exposes**: `/skil` → `› /skills  Skills · skills.list` above
  `skills.add`, `skills.get`, …. `/heal` → `› /health  Health · health.list` above `health.dismiss`, `health.list`.
- **A dependency refusal is actionable**: `mao plugins enable task-collab` on a home without backlog printed
  `error: task-collab needs backlog` and `hint: enable it: mao plugins enable backlog`.
- **`/decisions` has no key besides `esc`**, so its placeholder row (`No decision yet a guard records one when it
  refuses a call`) cannot be pressed into a decode error — the shape #2 fixed is not universal.

## What worked (do not regress)

- 33 screens declared, 21 reachable from `/` and the palette on a fresh home: the core `health`, `checkpoints`,
  `workspaces`, `processes`, `usage`, `plugins`, `accounts`, and the plugin `activity`, `mail`, `harnesses`, `config`,
  `profiles`, `drafts`, `memory`, `decisions`, `review`, `side`, `skills`, `goals`, `triggers`, `watchtower`. The other
  eight (`backlog`, `budgets`, `compute`, `devices`, `drops`, `federation`, `queue`, `tasks`) appear as soon as their
  plugin is on — `mao plugins enable backlog` + `task-collab`, generation 3, a restart, and `/tasks` listed its rows.
- Every reachable screen draws its title with its section and count, its rows, and a footer listing exactly the keys its
  spec declares (`[p] Pause  [u] Resume  [i] Progress  [esc] close`), at 80×24 and 120×40.
- The two screens fixed here answer a key on their empty row in one keystroke, inside the footer's own place, and each
  sentence names the command that fills the screen.
- `esc` closes a screen and returns the composer; `ctrl+q` leaves; the pairing id in the status line is stable across a
  screen and a resize (`pair 72567fd1`).

## Limits

- **No turn was run and no thread was opened.** Everything here is a read or a screen key: no message, approval, stream,
  prompt-history (`Ctrl+R`) or reconnect path is covered, and `portals`/`team` (which need a selected thread) were not
  driven.
- **One host.** This Linux box (CachyOS, x86_64, tmux 3.7c); not a WSL2 host and not a real ssh hop, so latency is not
  covered. Session L's report was WSL2, so the two are not cell-for-cell comparable.
- **The `skills.importable` failure depends on this host's `~/.claude`** (a synced skill folder with a file where a
  directory should be). The finding is that one unreadable folder fails the whole scan, not the folder itself.
- **`?` on a screen** was re-driven once on `/triggers` and on the composer; whether the screens' own footers make the
  overlay unnecessary is a design call, not a measurement.
- Findings in `apps/tui/src/app/**` are reported, not fixed: this order's `Own:` list ends at `plugins/*/src/tui/**`.

## Fixes landed here

| Finding | Commit | Failing-first test | What changed |
| ------- | ------ | ------------------ | ------------ |
| #2 | `5676129b` | `apps/tui/test/screen-triggers-empty.test.ts` | `plugins/triggers/src/tui/triggers.ts`: `rowOf` refuses the `empty` row with `there is no trigger here yet: \`mao triggers create <name>\` names one`, so `⏎`, `e`, `d`, `f` and `x` answer instead of decoding `{}` |
| #3 | `9bd9430d` | `apps/tui/test/screen-tasks-empty-claim.test.ts` | `plugins/task-collab/src/tui/tasks.ts`: `keyOf` refuses the `nothing-published` row with `nothing is published here yet: \`mao tool tasks.publish item=<id>\` turns a backlog item into a task`, so `c`, `r`, `v` and `⏎` stop sending `task: ""` |

Both commits are red on the code before them, for the assertion the finding names:

- `pnpm exec vitest run apps/tui/test/screen-triggers-empty.test.ts` → `AssertionError: the answer is not the decoder
  talking: expected 'the operation output does not match t…' to not include 'does not match the screen'`; green after.
- `pnpm exec vitest run apps/tui/test/screen-tasks-empty-claim.test.ts` → `AssertionError: the answer is not the decoder
  validating a task id … to not include 'Expected a value with a length of at least 1'`; green after.

Gates on this workspace: `node --run typecheck`, `node --run lint`, `node --run fmt:check`,
`node --run regen -- --check`, `node --run features:check`, and `pnpm exec vitest run` over the two new frame tests plus
`apps/tui/test/screen-triggers.test.ts` and `apps/tui/test/screen-tasks.test.ts` (the screens with a real record).

## The one thing I could not settle

Whether the thin client *should* report `channel: 'remote'`. Its doc comment says the transport is remote and the server
is local, which is exactly what `place` is for — but three predicates read `channel`, and a screen opened over a daemon
on the same machine behaves differently from the same screen opened in-process. The check that would decide it: print
`ScreenRegistry.entries(model).map(s => s.slash).length` from the running TUI's model for (a) `mao tui`, (b)
`node apps/tui/src/main.ts` and (c) `mao tui --url <this installation's own daemon>`; if (a) and (b) differ, the field is
the bug and not the gate.
