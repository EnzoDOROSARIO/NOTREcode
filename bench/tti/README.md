# Time to first interaction

Run from the repository root, serially, on an otherwise comparable machine:

```sh
node bench/tti/cli.ts
node bench/tti/tui.ts
node apps/cli/build.ts --out-dir /tmp/mao-tti-build --no-binaries
node bench/tti/web.ts /tmp/mao-tti-build/mao.mjs
```

Five samples per row; fresh isolated homes for terminal samples, source entry points (not the shipped bundle), warm OS caches. Web uses a built `mao serve --port 0`, a scripted-model scratch home, a seeded thread and fresh authenticated browser pages against one warm server. After the timed samples it records a separate Playwright trace in the scratch home, removed on teardown. The phone list includes opening Threads. CLI one-shot commands stop at first stdout; interactive commands wait for the REPL prompt on a PTY. TUI watches the end of the first synchronized paint and a queued key echoed by the application. These are wall times, including scheduling delays.

2026-11-29, Apple M4, macOS arm64, Node 24.11.1; load averages 42.60–45.59 during CLI, comparable contention for TUI, 8.28–8.82 during production web. Median (min–max), milliseconds:

| Surface                 | Median |      Range |
| ----------------------- | -----: | ---------: |
| `mao` prompt            |  12447 | 8638–13966 |
| `mao --help`            |   1727 |  1438–1907 |
| `mao threads list`      |  11072 | 8692–17223 |
| `mao chat` first stdout |   3592 |  3050–4011 |
| `mao repl` prompt       |   5892 |  5454–7005 |
| TUI first frame         |  13180 | 9699–14772 |
| TUI queued key accepted |  13201 | 9712–14805 |
| Web desktop composer    |    255 |    254–280 |
| Web desktop thread list |    250 |    246–264 |
| Web 390 px composer     |    255 |    255–266 |
| Web 390 px thread list  |    262 |    262–287 |

`mao chat` is a one-turn command, not the REPL; its first output is not evidence of an interactive chat prompt. The phone thread-list result includes opening the switcher. Contention and source-mode startup make these numbers unsuitable for comparison with the shipped-bundle budget in plans/03-harness.md.

## Built bundle against the source entry, before and after (2026-11-29)

The shipped bundle is what a person runs, and a source entry pays TypeScript loading on top of it. Measured on one host,
back to back, five fresh homes per row (`node bench/tti/cli.ts <entry> 5`): AMD Ryzen 7 3800X, WSL2/ext4, Node 24.22.3,
load average 1.6–2.0, warm OS caches. `before` is `3478eeb7`, `after` is the two commits that follow it (a read
dispatches on the shipped command table instead of booting to write it; the REPL prompt is drawn before the boot
finishes). Medians, milliseconds:

| Entry                      | Workload                 | Before | After |
| -------------------------- | ------------------------ | -----: | ----: |
| `apps/cli/dist/mao.mjs`    | `mao` prompt             |    762 |   360 |
|                            | `mao --help`             |    320 |   325 |
|                            | `mao threads list`       |   1065 |   491 |
|                            | `mao chat` first stdout  |    300 |   300 |
|                            | `mao repl` prompt        |    759 |   339 |
| `apps/cli/src/main.ts`     | `mao` prompt             |   1999 |   915 |
|                            | `mao --help`             |    652 |   648 |
|                            | `mao threads list`       |   2281 |  2269 |
|                            | `mao chat` first stdout  |    800 |   806 |
|                            | `mao repl` prompt        |   1963 |   904 |

`mao threads list` does not move from a source checkout, and cannot: narrowing a boot waits for `MAO_BUILD_ID`, because
there the shipped snapshot is the last build's and a plugin's own edit does not change it. The prompt rows move in both
entries, since the loop now draws before the runtime boots.

## TUI first frame, from the cache (2026-11-29)

`apps/tui/src/main.ts` — the `maocode-tui` entry — used to load the loop, the view and the built-in screens before it
could draw anything, and then draw an empty sidebar until the kernel answered. It now paints its first frame from the
file the previous session left (`<home>/tui/first-frame.json`): one file read, one `Paint.frame` at the depth asked for,
and the loop's module graph loads behind it.

Measured back to back on one host, five fresh homes per row, `node apps/tui/bench/startup.ts 5`, sources, Apple M1 Pro,
macOS arm64, Node 24.21.0, load average 7–10. `before` is `c4762149`, `after` is the change that follows it. Median
(min–max), milliseconds:

| Sample                        |                Before |                 After |
| ----------------------------- | --------------------: | --------------------: |
| first frame                   |        226 (192–362) |         178 (173–306) |
| kernel answered (`connected`) |       766 (710–1561) |        760 (697–1229) |

The rows are the point rather than the milliseconds: a frame carrying the thread list could not exist before `connected`,
and the first frame carries it now — 766 ms to 178 ms on this run. `bench/tti/tui.ts` measures `mao tui` through the CLI,
which never enters this file (`apps/cli/src/commands/tui.ts` boots its own kernel first), so that path keeps its numbers
until `p5-tui-startup` lands.

Recorded first frame with three threads in the cache, 80×24, `--color none`, from a PTY (styled rows and blank lines
kept, ANSI dropped):

```
 mao tui  ○ connecting

 threads
   why the TUI draws twice
   q38 first frame
   the fleet report

 the threads this terminal drew last; the runtime is starting

```

The loop's own model still starts empty: `TuiModel.subscriptions` returns nothing until the connection is ready, so the
sidebar is empty again for the few hundred milliseconds between the painted frame and the kernel's answer, and the rows
return with the real snapshot when the kernel lists them. Seeding the loop from the same file means changing
`apps/tui/src/runtime.ts` and `apps/tui/src/app/model.ts`, which this change does not touch.

## Interactive CLI recommendation

There is already a REPL (`mao repl`, or bare `mao` on a terminal), an optional TUI as the default interface, and setup prompts. `mao chat` sends a single turn rather than opening the REPL. Do not add a second interactive mode; improve discovery of the existing one. The smallest next step is to make help and onboarding explicitly point to `mao repl` and its `/help`, then test that guidance.

[Claude Code](https://code.claude.com/docs/en/interactive-mode) offers interactive slash commands; [Codex](https://developers.openai.com/codex/cli/slash-commands/) exposes workflow slash commands; [OpenCode](https://opencode.ai/docs/cli/tui/) has shell mode; [Gemini CLI](https://geminicli.com/docs/cli/cli-reference/) documents its REPL; [Aider](https://aider.chat/docs/usage/commands.html) offers in-chat commands; [gh](https://cli.github.com/manual/gh_help_environment) supports disabling interactive prompts. Adapt discoverability to the existing command table rather than copying a second registry.

## Profiling follow-up

A source-mode `node --cpu-prof` run of `threads list` showed time in file reads, module compilation and SQLite initialization; the CPU profile also contains idle time, so sample counts are not wall-time attribution. Nearest application frames in sampled stacks were `plugins/mcp/src/catalog.ts:84` (216 samples), `packages/runtime/src/builtin.ts:27` (31), and `apps/cli/src/command-aliases.ts:167` (30). These are inclusive stack attributions, not proof of exclusive cost or of the slowest TUI path. Work order: profile the TUI and a shipped bundle with symbolized stacks and a Playwright trace, then compare a safe change on the same workload. A separate TUI `--measure` CPU profile without a PTY ended at input EOF before connection; a repeat under a PTY exited successfully but still produced only a handful of application-frame samples. Neither can rank startup costs. One separate development-server Playwright trace recorded `goto` at 951 ms and `fill` at 422 ms; these are action durations, not independent render or source-level costs. No optimization is claimed here.
