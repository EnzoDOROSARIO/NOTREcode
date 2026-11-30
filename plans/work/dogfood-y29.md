# dogfood Y29: maocode's agent measures a code-mode program's start cost (2026-11-30)

A dogfood session on the Mistral Vibe runtime in this worktree. The task below was handed to the agent, the supervisor
kept only what the agent produced and recorded where the harness got in the way. This file is the report copy; the same
table is in `~/notes-gy29-dogfood-codemode-bench.md`.

**Task (verbatim).** plans/17 E2 claims a code-mode program costs ~100–150 ms to start (process per program). Write
`bench/codemode-spawn/main.ts`: run 20 trivial programs through the codemode sandbox, print median and p95
spawn-to-first-output, write a README with the numbers and the host. No `node:*`; no test asserts time.

**What landed.** `bench/codemode-spawn/main.ts` (new) and its `bench/codemode-spawn/README.md` (new). The bench builds
the real sandbox with `makeSandbox()` from `plugins/codemode/src/sandbox.ts` — the same thing `code.run` uses — and runs
`return 1` through it once per program, timing the `execute` call with `Clock.currentTimeNanos`. A trivial program
answers in a single line (its `done` message), so that duration is both spawn and the program's whole run. Two warmup
launches are discarded so the first `node` start after a checkout does not dominate. Flags: `--runs` (20), `--warmup`
(2), `--json`.

Measured, `Apple M1 Pro, 10 cores, 16 GB, macOS 26.5.1, Node 24.21.0, load average 3.66`:

| run                 | programs | median | p95 | mean | min | max |
| ------------------- | -------- | ------ | --- | ---- | --- | --- |
| first               | 20       | 90 ms  | 92  | 90   | 89  | 93  |
| rerun, same session | 20       | 91 ms  | 93  | 91   | 88  | 93  |

Every one of the 40 samples is 88–93 ms; the rerun's median is 1 ms from the first, and its p95 1 ms. The README states
that spread as the number's own precision, so a later run that lands outside 88–93 ms on this machine is a change worth
looking at, and one inside it is the machine breathing.

**Failing-first (the first run, unchanged code):** the script as first written passed `(yield* Stdio.Stdio).args`
straight to the flag parser, and `Stdio.args` is an `Effect<ReadonlyArray<string>>`:

```text
$ node bench/codemode-spawn/main.ts
ERROR (#1): TypeError: args.indexOf is not a function
    at value (bench/codemode-spawn/main.ts:28:24)
    at parse (bench/codemode-spawn/main.ts:32:18)
```

Green after the one-line fix (`yield* (yield* Stdio.Stdio).args`), first measured run as above. The plugin's own bench
was run straight after, on the same Mac, and splits the same cost: spawn-ready 90 ms median, empty program 90 ms, one
`api` call 91 ms, a 100 ms busy loop 190 ms, and launch minus its own spawn-ready 0 ms (p95 3 ms) — so the 90 ms is the
child's boot and no per-program cost hides above it.

Gates on the change: `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check`,
`node --run features:check` — all current, and no test in the landing path (`pnpm exec vitest run bench/codemode-spawn`
finds none, as the order asks: a bench asserts nothing).

**Verified:** `node bench/codemode-spawn/main.ts` twice → median 90 ms then 91 ms, p95 92 then 93.
**Verified:** `node plugins/codemode/bench/spawn.ts 20` → spawn-ready 90 ms, busy loop 190 ms, split 0 ms.
**Unverified:** any other machine. The README's 132–186 ms for a Linux box is the plugin README's number, not remeasured
here.

| #  | Friction                                                                                                                                                                                                                                                                                                                                                 | Severity | Evidence                                                                                                                       | Cheapest fix, and the seam                                                                                                                                                                                                                                                                                                                                |
| -- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | plans/17 E2 says "A latency claim; no bench", and the order therefore asked for a bench — but one already exists: `plugins/codemode/bench/spawn.ts` (111 lines, four rows plus the launch-minus-boot split), and `plugins/codemode/README.md` already cites it for Open 4. Two scripts now measure the same launch, and the two disagree on nothing except which number they print | Medium   | `plans/17-verification-debt.md:126`; `plugins/codemode/bench/spawn.ts`; `plugins/codemode/README.md:143`                        | Point E2 at the bench that exists (`spawn-ready` vs `empty program` vs `launch − spawned-ready`) and keep this folder for E2's own phrasing — 20 programs, median and p95 — with the README naming the other script. Seam: a `plans/17` row, lead-owned, so this session could only report it.                                                             |
| 2  | `plugins/codemode/README.md`'s "Measured" section quotes 160–190 ms of boot and 132–186 ms on a Linux box with no host, load or date, and the same script on the same Mac today gives 90 ms. A reader comparing today's number to that table concludes a regression that is not there                                                   | Medium   | `plugins/codemode/README.md:116-121`; `node plugins/codemode/bench/spawn.ts 20` → 90 ms                                   | Every measured table carries its host, load average and date, as `bench/codemode-spawn/README.md` does, and names the command that regenerates it. Seam: the plugin README, one paragraph.                                                                                                                                                               |
| 3  | Every bench hand-writes its own flag parser — `value(flag, fallback)` appears in `bench/steady-state/stream-turn.ts`, `bench/codemode-spawn/main.ts`, `plugins/codemode/bench/spawn.ts` — and none of them types the `Stdio.args` effect, so the four-line mistake above (`args.indexOf is not a function`) is available in each. This run paid for it | Low      | `bench/steady-state/stream-turn.ts:35-46`; `bench/codemode-spawn/main.ts:24-31`; the first run's traceback in this file         | One `bench/flags.ts`: `flags(args: ReadonlyArray<string>)` with `count(name, fallback, minimum)` and `has(name)`, imported by the benches. Seam: `bench/`, nothing in `src`.                                                                                                                                                                             |
| 4  | No checker sees `bench/**`: `tsconfig.json`'s `include` lists `packages/*/src`, `plugins/*/src`, apps, `poc`, `verification/src` and a handful of `tooling/` folders, but no `bench/`, so a bench script is a knip entry that runs with `node` and is never typechecked. This session's first run died on `Stdio.args` being an `Effect`, which a checker would have caught before the process started | Medium   | `tsconfig.json` `include` globs (no `bench/`); the traceback in this file | Add `bench/*/*.ts` to the root `include` and let `node --run typecheck` cover what `knip.jsonc` already declares entry points (expect a first run to surface a few existing bench errors to fix). Seam: root `tsconfig.json`, one line, lead-owned. |
| 5  | AGENTS.md requires a bench to name its hardware, and `HostShape` carries `platform`, `arch`, `nodeVersion` and memory but no hostname, CPU model, core count or load average — so every README writes the machine by hand from `sysctl`/`uptime` and the figure drifts out of the run it describes | Low      | `packages/host/src/contracts.ts:37-48`; this README's host line, produced by hand from `sysctl -n machdep.cpu.brand_string`      | Add one `machine: Effect.Effect<{ hostname, cpuModel, cpuCount, loadAverage }>` to `HostShape` and have benches print it in their header. Seam: `packages/host`, beside `totalMemory` and `networkAddresses`.                                                                                                                                             |
| 6  | The dogfood recipe the order cites, `.tmp/briefs/e/dogfood-e5.md`, does not exist in an executor worktree: the session rules came from the order text again (third report to say so, after K23 #4 and U30 #5)                                                                                                                          | Low      | `ls .tmp` → no such directory                                                                                                  | Ship the rules inside the order, or point at a path a fresh workspace has.                                                                                                                                                                                                                                                                              |
| 7  | The order's `Own:` list names `bench/codemode-spawn/**` and `plans/work/dogfood-y29.md` but not `plans/work/README.md`, while the same rules require a row there for every new report — both cannot be satisfied (U30 #6, still open)                                                                                                       | Low      | this order's `Own:` against its rule 4; the row added for this file                                                            | Name `plans/work/README.md` in `Own:` for every `plans/work` order.                                                                                                                                                                                                                                                                                      |
| 8  | A dogfood order in an executor worktree has no way to hand its task to maocode's own agent: the scripted-model route (`verification/src/scratch`, a JSON list of turns the instance replays) drives the app without tokens but can only replay turns it was handed, and a real runtime spends the allowance. This session's work was therefore done by the executor directly, not by maocode's agent | Medium   | `verification/src/scratch/instance.ts:39-66`; the order's "every change comes from maocode's own agent" against this worktree's tooling       | Say it in the order: dogfood orders that land on an executor are "the executor performs the task and records its own friction", and keep the maocode-agent recipe for the supervisor's own machine where a runtime is configured. Or give the scratch route a write-capable scripted program list so an agent can still run a fixed task end to end. |

**Fit.** The seam the order named (`plugins/codemode/test/sandbox.system.test.ts`, which runs programs through
`code.run`) held, and the cheaper framing held with it: `makeSandbox()` is the spawn, `code.run` only wraps it in
allowlist and journal work, so a bench against the sandbox measures the cost the claim is about without a kernel, a
storage layer or a scratch home. Two files, no `node:*`, no assertion on time. That the measurement already existed
elsewhere, and that its recorded numbers cannot be compared to today's, is the friction worth fixing before the next
latency claim is written down.
