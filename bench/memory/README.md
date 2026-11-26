# Memory bench

How much memory maocode costs per scenario, recorded per commit and machine, compared by a periodic check.

```sh
node apps/cli/build.ts --out-dir /tmp/mao-memory/dist   # the build to measure
node bench/memory/run.ts --runs 5 --out /tmp/x.jsonl    # measure (5 runs per scenario)
node bench/memory/run.ts --runs 5 --harnesses --record  # the same, plus pi/Codex/Claude Code/opencode/DSH
node bench/memory/compare.ts --candidate /tmp/x.jsonl   # compare with the committed ledger
node bench/memory/run.ts --runs 5 --record              # record the ledger after a deliberate change
```

Nothing spends: every run points the CLI (and, with `--harnesses`, pi, Codex, Claude Code, opencode and DSH) at a local
mock LLM (`bench/memory/mock-llm.ts`) that streams 60 chunks over 30 s, so no provider is called.

## The metric: footprint, not RSS

`phys_footprint` (Activity Monitor's "Memory", `footprint -p`) is what the ledger keeps, summed over the process tree the
bench spawned: a `serve` runs plugin daemons beside it, so one pid is not the cost. RSS is recorded too, but it is
secondary: on macOS it counts mapped binary pages and swings up to 2× with memory compression for the same build
(`plans/rss.md`), while the footprint of one build stayed within ±3 MB at idle. A booted Node process also drops 30–70 MB
after its first major GC, which is why a scenario measures a window of 1 Hz samples and the ledger stores the median.

## Scenarios

| Scenario                                      | What runs                                                                                                                                                                                                             |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oneshot.version`                             | `mao --version`, peak footprint from `/usr/bin/time -l`                                                                                                                                                               |
| `oneshot.threads-list`                        | `mao threads list --json`, same                                                                                                                                                                                       |
| `repl.idle`                                   | `mao --profile minimal repl`, stdin piped; samples at prompt + 20 s (boot work settles before then)                                                                                                                   |
| `repl.turn`                                   | the same REPL, `say hi` typed; samples while the mock streams the answer                                                                                                                                              |
| `serve.idle`                                  | `mao serve`, samples 10 s                                                                                                                                                                                             |
| `serve.turns-3` / `serve.turns-10`            | one server, 3 / 10 `threads.create` → `messages.send` → `agent.run` turns over `POST /invoke`, sampled while the turns stream                                                                                         |
| `serve.after`                                 | 3 turns, waited out, one sample 15 s after the last stream ended                                                                                                                                                      |
| `<harness>.idle` / `.midturn` (`--harnesses`) | pi, Codex, Claude Code, opencode, DSH in a PTY (a tmux pane), each in a fresh isolated config dir; a missing binary is skipped. `dsh` measures `dsh web` idle and `dsh headless` mid-turn: a web turn needs a browser |

Each scenario uses a fresh `MAOCODE_HOME` (a shared home logs SQLite lock warnings and carries state between runs) whose
`config.json` adds a `mock` model account over the mock LLM, plus `server.expose`/`server.tokens` for the serve scenarios.
`variant` names the runtime the entry measured: `node` (the flags line 1 of `mao.mjs` runs, so the shipped shebang),
`bun-binary` when the build has `mao-bun-bytecode`, or `<harness>@<version>`.

## The ledger

`bench/memory/results/ledger.jsonl` is committed, unlike the other verification results: every entry is keyed by commit
and machine (`machineKey` in `verification/src/memory/ledger.ts`, e.g. `Mac16,1-24gb-darwin-arm64`), so a later run
compares against the last recorded commit on the same machine and the file says when a regression entered. `--record`
appends; nothing rewrites history. Keep one entry per key and commit: a rerun at the same commit would only shadow the
recorded baseline, which `compareLedger` already skips (it wants the newest entry with a _different_ commit).

## The regression rule

`verification/src/memory/ledger.ts` (`compareLedger`) flags a row when the footprint median grew by **more than 10 % AND
more than 5 MB** over the newest ledger entry for the same machine, scenario and variant whose commit differs. Both bounds
are needed: the noise measured for this bench is ±3 MB at idle and ±15 MB mid-turn, so a small scenario must not fail on
absolute noise and a large one must not fail on a percentage the noise already explains.

`compare.ts` prints one row per key and exits 1 when any row regressed, which is what `memory/ledger` (`node
verification/src/main.ts --only memory/ledger`, darwin only, costs nothing, slow) runs: it builds the working copy into a
temp dir, measures one pass of every scenario, compares against the last recorded commit on this machine, and fails with
the table and the hint to record a deliberate change with its reason. A row that regressed is measured once more before
the check fails: the footprint swings with GC between boots, and the runner bounds a check to 300 s, which is why one pass
(not the five runs a recorded entry keeps) is what the periodic run does.

## Numbers

`plans/mem-compare.md` §1 holds the cross-harness table measured with these scenarios' reference implementation
(`/tmp/mem-compare`), and `plans/03-harness.md` "Performance budgets" the budgets that follow from it.
