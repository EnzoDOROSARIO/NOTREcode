---
name: quality-session
description: Run a real-user quality session on maocode — choose a surface (CLI, web, TUI, remote) and a host (this Mac, the CachyOS box over ssh or a DSH remote thread, or this Mac against a CachyOS server), set up a scratch home that never touches ~/.maocode or the live :7340 server, drive the app like someone who just installed it, and turn what breaks into a ranked report plus the cheapest failing-first fixes. Use when enough user-facing changes landed since the last report, before a release or milestone, or when asked to QA, dogfood, hunt UX bugs, test the app as a new user, or write a QA report.
---

# Quality session

A quality session is one person using the product the way the docs say, on a real host, writing down what happened.
It finds what tests cannot: a first message that dead-ends, a help list that hides a command, an overlay that shows
the frame through it, a documented remote flow with no implementation. **The report is the product; fixes are a bonus.**

Sessions already run, with their reports and the commits they produced: [references/last-sessions.md](references/last-sessions.md).

## 1. Decide whether to run one

There is no schedule. Judge from the log, never from a calendar:

```sh
# `<last>` is the "Next session starts at" anchor in references/last-sessions.md:
# the latest landing of any session, not the report written last
jj log -r '<last>..main@origin' --no-graph -T 'description.first_line() ++ "\n"' | wc -l
jj log -r '<last>..main@origin' --no-graph -T 'description.first_line() ++ "\n"' | grep -E '^(feat|fix)\('
```

The second list is the surface list: the scope in `fix(web)` / `fix(tui)` / `fix(serve)` names the commit's area, so
the subjects already tell you which surface moved and which host can falsify it. Run a session when any of these holds:

1. Roughly 20+ user-facing commits landed (`apps/cli/src`, `apps/tui/src`, `apps/web/src`, `plugins/*/src`,
   `packages/runtime/src`, generated help): enough that nobody has driven the whole flow since.
2. A command or operation was added, renamed or removed, or `--help` text changed: help that lies is the cheapest
   blocker to find and the most embarrassing to ship.
3. A first-run, empty-state, error, pairing or transport path changed: those need a fresh home to be seen at all.
4. `docs/**` now promises a flow (`docs/catalog/*.md`, `docs/guide/*.md`) that no test drives.
5. A previous report's findings were claimed fixed and never re-driven.

Skip it for a single landed fix with a green regression test, and skip it for pure refactors: nothing a user sees moved.

## 2. Pick the surface and the host

A session covers **one surface on one host** — that is what makes its report readable. Cover the rest in later
sessions, or in parallel by handing each to an executor.

| Surface | What the person does                                       | Hosts that falsify it                    |
| ------- | ---------------------------------------------------------- | ---------------------------------------- |
| CLI     | installs, `--help`, setup, threads, plugins, doctor, serve | macOS, CachyOS                           |
| Web     | first message, palette, settings, plugins, phone at 390    | macOS, CachyOS                           |
| TUI     | panes, overlays, keys, palette, resize, reconnect          | macOS, CachyOS (tmux)                    |
| Remote  | this Mac against a `mao serve` on the CachyOS box          | macOS client, CachyOS server             |

Rotate surfaces the commits touched: re-running one surface on one host mostly re-finds known findings, so change the
host or the account state (no model, no organization, no plugins) to reach new ones.

## 3. Isolate first, then drive

Three rules, no exceptions: scratch `MAOCODE_HOME`, own project directory, own ports. Never `~/.maocode`, never the
live `mao serve` on 7340. Recipes per host, including the CachyOS tmpfs limit and the pairing commands:
[references/setup.md](references/setup.md).

How to drive each surface — bundle build, offline model, tmux `capture-pane`, Playwright at 1280 and 390, `curl` for
sign-in: [references/surfaces.md](references/surfaces.md).

Behave like the doc's reader: follow the quick start literally, paste the commands the product prints, and stop where
the doc stops. A workaround you invented is itself a finding.

## 4. Write the report

One file per session, `.tmp/qa-<surface>-<date>.md`, ranked worst first, one row per finding. Columns: `#`, step,
verbatim output (trimmed, never paraphrased), what a user expects, severity (`blocker` / `high` / `medium` / `low`),
status. Plus a "what worked, do not regress" list and a limits section. Full format, severity rules and evidence naming:
[references/report.md](references/report.md).

## 5. Re-check tonight's breakage before hunting new bugs

These broke in real sessions, are fixed, and each regressed once already — run them first, and file a regression as a
blocker:

1. `mao plugins install docs/guide/hello-plugin` in a fresh home — untrusted as well as `--grant trusted`.
2. `mao plugins disable hello` then `mao plugins enable hello`, then `mao plugins info hello`.
3. `mao --help` in an empty directory: generated commands (`doctor`, `profiles`, `approve`) must be there.
4. Web, fresh home: send the first message with no model account — it must answer, not print `AgentModelMissing`.
5. Web at 390: the phone header, the drawer and a failed run's space.
6. TUI: `?` opens help, an overlay paints its rectangle, `/budgets` exists, `capture-pane` never shows the frame
   through an overlay.
7. Remote: `mao web servers`, `mao web open <name>`, `mao tui --url <paired address>` (the pairing supplies the token),
   `mao threads new --server <name>` (say which project it was filed under).
8. `mao doctor` exits non-zero on `worst: fail`; `mao setup` piped exits non-zero while incomplete.
9. `mao serve` on a project with no `.maocode`: no warning, and a 404 for a path nobody built.

## 6. Fix the cheapest real problems, hand the rest on

1. Per session, fix the low-risk findings with a visible fix: wording, help text, one flag, one missing icon, one
   exit code. Each gets a failing-first test — the check that reproduces the verbatim line, red before, green after.
2. Leave anything needing a design decision, a new operation or a rewrite as a ranked finding: no second refactor here.
3. Hand the rest to executors with disjoint directories, one finding each, and a brief that carries the verbatim output
   and the failing test to write: [plan-and-delegate](../plan-and-delegate/SKILL.md).
4. Gates before claiming done: `pnpm run check` or the touched subset — `typecheck`, `lint`, `fmt:check`,
   `regen -- --check`, and the suites the fix touches. `apps/cli/test/render-parity.test.ts` baselines move with any
   user-visible CLI wording (`MAOCODE_RENDER_BASELINE=<case>`), and generated help with `pnpm run regen`.

## 7. Clean up, then record

Stop only the PIDs and tmux sessions you started (never `pkill -f`), delete the scratch homes, projects and worktrees,
and confirm the live installation and its `~/.maocode` were untouched. Then add the session's row — date, surface, host,
report path, top findings, commit range — to [references/last-sessions.md](references/last-sessions.md), the file step 1
reads, and move that file's `Next session starts at` line to the newest landing across every row: a session running in
parallel can land after yours.
