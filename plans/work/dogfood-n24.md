# dogfood N24: maocode's agent fixes doctor's pnpm version reading (2026-11-29)

A dogfood session on the Mistral Vibe runtime in this worktree: the task below was handed to maocode's own agent
(`mao -p --agent vibe`, `plugins/agent-runtimes` driving the Vibe CLI, DeepSeek V4.1 Flash), the supervisor committed
only what the agent produced and recorded where the harness got in the way. This file is the report copy; the same
table is in `~/dogfood-n24-REPORT.md`.

**Task.** `mao doctor` reported `fail tools pnpm 12.0.0 is below 12.23.0` on a Mac whose `pnpm --version` prints
12.23.0. Reproduce it first with the same `env -i PATH=$PATH HOME=<scratch>` shape, find whether doctor reads a
different pnpm (a corepack shim, a `packageManager` field, a cwd without one) or misparses the version, and fix it with
a failing-first test.

**What landed.** `packages/runtime/src/toolchain.ts` probes each manifest row from a fresh temporary directory that
pins no `packageManager` (so the answer is the tool the machine has, never the project `mao doctor` was started in),
and the pnpm row's `why`/`upgrade` now say that the check reads the first `pnpm` on `PATH`, that `packageManager` only
re-executes the pin inside a project, and how to put the pinned release first. `packages/runtime/test/toolchain.test.ts`
gained two tests (a `sh` stand-in that answers `--version` per directory, the way pnpm does; the below-floor pnpm hint
naming its cause and its next step). `pnpm exec vitest run packages/runtime/test/toolchain.test.ts
packages/runtime/test/doctor.test.ts` → 21 passed; `node --run typecheck`, `node --run lint`, `node --run fmt:check`,
`node --run regen -- --check` and `node --run features:check` → current.

## The reproduction the order asked for

`pnpm` on this Linux box is 12.23.0 and `package.json` pins `packageManager: pnpm@12.23.0`. pnpm's
`manage-package-manager-versions` re-executes the pinned release, so `pnpm --version` answers per directory — and
`mao doctor` inherited the caller's cwd:

```
### doctor from the repo root (cwd has packageManager pnpm@12.23.0)
warn    tools     git 2.43.0 is below 2.45.0

### doctor from /tmp/n24sw (its package.json pins pnpm@12.9.0)
fail    tools     pnpm did not print a version and git 2.43.0 is below 2.45.0
          → pnpm: run `pnpm --version` by hand: it must exit 0 and print a version. …

### pnpm --version in the same two places
12.9.0
12.23.0

### doctor from a directory with no package.json
warn    tools     git 2.43.0 is below 2.45.0
```

That is the reporter's Mac, one step further: the same seam shows the version of the pnpm a directory pins (or a
"did not print a version" dead end when the switch has to download and the probe's 5 s timeout fires) instead of the
pnpm the machine has. On the Mac the first binary on `PATH` is a stale `@pnpm/exe` 12.0.0, so the row named that.

## Numbers

| metric | value | source |
| --- | --- | --- |
| turn 1, wall time | ~5 min, killed with the wrapper at 300 s; the agent finished its edit anyway | `ps`, `git status` |
| turn 2, wall time | 105.8 s (`duration_ms`) | `-p --output-format json` |
| turns | 1 each | `num_turns: 1` |
| tokens, turn 2 | 468,752 in / 7,826 out, 450,176 cached (96 %) | `usage` in the result |
| cost | `total_cost_usd: 0` — a subscription account | result |
| model | Vibe runtime default `deepseek-v4-1-flash-1017` (`plugins/agent-runtimes/src/protocol-vibe.ts:17`) | `agent.model` extension on both threads |
| human interventions | 2 (I started turn 2; the harness limit, not the agent) | — |
| defects hit during the turns | 0 retries, 0 approval prompts, 0 stalls once running | thread messages |

**Model comparison with a dshfiles session:** `unverified` — this session has no dshfiles twin.

## Findings

| # | Friction | Severity | Evidence | Cheapest fix, and the seam |
| - | --- | --- | --- | --- |
| 1 | The `tools` check read the tool of the directory `mao doctor` was started in: `fail pnpm did not print a version` from a project pinning another release, `pnpm 12.0.0 is below 12.23.0` on the reporter's Mac, no problem from the repo root. **Fixed this session** (`f537a394`). | Critical (a false `fail` with a dead-end hint) | `packages/runtime/src/toolchain.ts` probe spawn had no `cwd` | Give the probe a cwd that pins nothing: `FileSystem.makeTempDirectoryScoped` + `ChildProcess.make(..., { cwd })`. Seam: `probe`, `Toolchain.read`. |
| 2 | An interrupted `mao -p` leaves its durable run `running` forever and loses the turn's answer, although the agent's edits landed; the next `-p` in the project then **reuses that thread and blocks on the dead run**, and only `mao runs cancel <id>` clears it. | Major | `mao runs list` after the kill → `state running`, `output: null`; the second `-p` hung 12 min on the same thread; `runs cancel` → `cancelled running`, after which a fresh thread ran normally | A boot/inbox sweep that marks a run whose child is gone `failed` with `runs retry` as the hint, and `-p` starting a new thread when the last run of the thread is not live. Seam: `plugins/runs` recovery + `agent-runtimes` turn start. |
| 3 | `mao accounts --help` and `mao accounts adopt --help` → `error: unknown command "accounts"`, although `mao --help` lists `accounts` under EVERYDAY and `mao accounts adopt vibe`'s own hint says "Run `mao accounts adopt --help`". The help is a dead end that names itself. | Major (rule 11) | `apps/cli/src/cli.ts` help resolution for a group whose verbs are generated | Resolve a group's own page when it has generated verbs (`mao accounts --help` → the group screen `mao --help --all` already prints). Seam: the `help` command's word resolution. |
| 4 | `mao ops describe accounts.adopt` → `no operation named accounts.adopt`, and `ops list --json` has no `accounts.*` row, while `mao --help --all` lists fourteen `accounts` verbs. The registry is the surface scripts and agents read, and it does not know them. | Minor | `ops list --json`, `ops describe accounts.adopt` | Generate the `accounts.*` commands from registry rows like every other group (or keep them out of `--help --all`). Seam: `apps/cli/src/exposed/*.gen.ts` + `apps/cli/src/contributed-index.ts`. |
| 5 | `node apps/cli/build.ts --no-binaries` prints `dist/mao.mjs` and writes `apps/cli/dist/mao.mjs`; following the documented step gives `MODULE_NOT_FOUND`. Reported by dogfood a1 and e5, still true. | Minor | `apps/cli/build.ts:132` label vs the write path | Print the path it wrote. One string. |
| 6 | `mao -p --output-format json` prints nothing until the turn ends: a 105 s (or 5 min) turn has no progress signal, so I watched `git status` and `ps`. Reported by e5, still true. | Minor | turn 1 and turn 2 | Mention `--output-format stream-json` in the JSON shape line of `mao -p --help`. |
| 7 | `mao models list` has no `vibe/*` row (`vibe`'s default model is not in the catalog), so `--model vibe/deepseek-v4-1-flash` fails with "no configured provider can serve model". I used `--agent vibe` instead. Reported by e5. | Minor | `mao models list` after adopting the login | List each runtime agent's default model, or name `--agent <runtime>` in that failure's hint. Seam: `agent-runtimes` + `models list`. |
| 8 | The order cites `.tmp/briefs/e/dogfood-e5.md`, which does not exist in an executor worktree; the session rules had to be inferred. Reported by k23. | Minor | `ls .tmp/briefs/e/` → no such directory | Ship the session rules inside the order. Seam: the order template. |
| 9 | The reporter's Mac row is now stable and true, but nothing in the CLI can say "the binary in front of your pin is stale" without the row explaining it — done in words this session, not by measurement: I cannot read that Mac. | Minor | the new `why`/`upgrade` strings | None left; a real Mac would confirm `pnpm self-update` on a `@pnpm/exe` global. |

**Fit.** This one fitted the agent well: the defect was a missing spawn option with a real child process to observe,
the test could use a real `sh` stand-in instead of a mock, and the second turn's work was wording with a buildable
assertion. What did not fit is the harness around it — finding 2 cost more time than the fix.
