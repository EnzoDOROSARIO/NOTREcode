> Status (2026-11-27): **Partly landed**. A (memory ledger) and subsequent per-turn check: tvoxwons, ywxrzzny; no claim that every follow-up shipped.

# Plan: mem-compare — maocode memory vs pi / DSH / opencode / Claude Code / Codex, options, versioned memory bench

Base: `main@origin` (measured at `0e20f893f161`). Executors: `node tooling/agent-workspace/main.ts mem-bench` (chunk A) and
`… mem-daemon` (chunk B). All numbers: Apple M4 (24 GB), macOS, Node 24.11.1, Bun 1.4.2, load average 31–70 (other
agents), 2026-11-25. Metric: **phys_footprint** (`footprint -p`, summed over the process tree), RSS secondary (plans/rss.md:
RSS swings 2× on macOS). Scratch tools (reference implementations to port): `/tmp/mem-compare/tools/` (`mock-llm.mjs`,
`drive.py`, `tree-mem.sh`, `serve3.sh`, `conc3.sh`); raw data `/tmp/mem-compare/{results,settled,conc}.jsonl`.

## 1. What we measured (no tokens: every harness pointed at a local mock LLM streaming 60 chunks over 30 s)

Each harness ran in an isolated config dir (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `PI_CODING_AGENT_DIR`, `XDG_*`, `DSH_HOME`,
`MAOCODE_HOME`) with a fake key against `http://127.0.0.1:18080` (Anthropic Messages / OpenAI Chat / OpenAI Responses).
Interactive TUIs in a PTY (120×40); mid-turn = max of samples at prompt +8 s / +16 s. Median of 5 (settled: of 3).
"3 concurrent" = 3 one-shot processes (`-p` / `exec` / `run` / `headless`) mid-turn, summed, median of 10 × 1 Hz samples
over 3 runs; `mao serve` rows = one server running N `agent.run`s via `POST /invoke`, median (max) of 20 × 1 Hz samples.

| Harness (runtime) | Idle +10 s | Idle settled +30 s | Mid-turn | 3 concurrent turns | Idle RSS |
|---|---|---|---|---|---|
| maocode REPL, Node default flags | 174 | 146 | 98 | `mao -p` ×3: 325 | 114 |
| maocode REPL, Node `--max-semi-space-size=2` (plans/rss.md B1) | 100 | 80 | 110 | — | 117 |
| **maocode `mao serve`, Node default** (N threads, one process) | 136 | — | N=1 106 | N=3 97 (max 174); N=10 186 | 140 |
| **maocode `mao serve`, Node + semi-space cap** | 79 | — | N=1 104 | **N=3 99 (max 127); N=10 119 (max 142)** | 110 |
| ″ + `--optimize-for-size` | 84 | — | 80 | — | 116 |
| ″ + `--lite-mode` | 73 | — | 74 | — | 88 |
| maocode Bun bytecode binary (REPL; serve N=3) | 104 | 104 | 100 | serve N=3: 113 | 85 |
| maocode `bun dist/mao.mjs` | 103 | — | 101 | — | 126 |
| pi 0.99.1 (Bun binary) | 67 | 63 | 73 | 176 | 75 |
| Codex 0.159.2 (Rust, `--no-daemon`) | 31 | 28 | 37 | 78 | 86 |
| Claude Code 2.1.314 (Bun binary) | 110 | 110 | 136 | 308 | 154 |
| opencode 2.0.20 (Bun) | 98 | 104 | 144 | 132 | 139 |
| DSH 0.2.2-rc.2 `dsh web` (scratch home, no client) | 186 | 305 | — | — | 190 |
| DSH `dsh headless` (one-shot, mid-turn) | — | — | 204 | 531 | 79 |

Also measured: the user's live DSH web server (4 h uptime, many threads) = **1.85 GB footprint** (RSS 549 MB), each of
its `claude -p` children 170–225 MB. Floors: `node -e` idle 11 MB, `bun -e` 4 MB; a **bundled** Effect thin client
(effect + socket + schema, 100 kB, rolldown) idles at **14 MB (Node) / 9.6 MB (Bun)**; the same imports unbundled from
`node_modules` cost 84 MB. One-shot `--version` peak footprint: Node 29, `bun mao.mjs` 26, Bun bytecode binary 33,
Bun plain binary 39 (the embedded-chunk cost is ~+7 MB one-shot and ~0 at idle: binary 104 vs `bun mao.mjs` 103).

**Leak found:** 39 `plugins/processes/src/supervisor/daemon.ts` processes (ppid 1) whose `--home` (a deleted
`maocode-cli-*` test temp dir) is gone, each 69–87 MB footprint (~3 GB total) and together 38 % CPU: `poll` reads the
missing control dir every 20 ms, `orElseSucceed([])` hides the error, and nothing ever completes `shutdown`.

## 2. Why maocode is where it is

1. One process = one full kernel: the REPL boots every built-in (~102 chunks / 2.96 MiB JS, plans/rss.md §1); N threads
   in N terminals = N kernels. pi/Claude/opencode do the same with less JS; Codex is native.
2. V8 young generation stays committed (64 MB) after boot: default-flag idle 146–174 vs 80–100 with the semi-space cap.
3. Bun is not a memory win for the long-lived REPL (104 vs Node+cap 80); it wins cold start only.
4. Mid-turn growth is small (+0–30 MB): the turn is not the problem, the booted kernel is.
5. `mao serve` amortises the kernel: with the semi-space cap, 1 → 10 concurrent turns costs 104 → 119 MB median
   (110 → 142 max), i.e. **~2–3.5 MB per extra concurrent thread**, against 80–146 MB per extra REPL process. 10
   threads in one server (119) use less than 3 `mao -p` (325), 3 pi (176) or 3 Claude Code (308); only Codex (78) is lower.

## 3. Options ranked (MB per session saved / effort / risk)

| # | Option | Saves (evidence) | Effort | Risk | Disposition |
|---|---|---|---|---|---|
| 1 | Supervisor exits when its home/control dir is gone | ~3 GB + 38 % CPU on this dev box today | S | low | **chunk B** |
| 2 | Node `--max-semi-space-size=2` in shebang + LKG shim | idle 146 → 80 | S | low | plans/rss.md chunk B (do not redo) |
| 3 | Lazy SDK/parser imports | −0.67 MiB JS | S | low | plans/rss.md chunk A |
| 4 | Lazy plugin activation (load a built-in on first use) | up to −2.3 MiB JS, est. −20–40 MB | M | M | **p-lazy-plugins** (parallel planner; do not duplicate) |
| 5 | Thin client + shared kernel: REPL/TUI attaches to one `mao serve` per home (opt-in, idle-exit, no auto-updater) | per extra session ~15 MB client + ~2–3.5 MB in the server, instead of 80–146 (thin-client probe 14/9.6 MB; serve N=10 = 119 MB) | L | M (daemon lifecycle; Codex 0.157 got backlash for an auto-started daemon that leaks env and kills turns on update) | CANDIDATE → lead adds to plans/03 |
| 6 | `--optimize-for-size` / `--lite-mode` | idle −16 / −27 vs cap alone | S | M: disables TurboFan/Maglev → CPU-heavy paths slower; needs a throughput bench | CANDIDATE, bench first |
| 7 | Bundle the supervisor daemon as its own rolldown entry | each daemon 70–87 → est. ~20 MB; also fixes F17 (bundled `mao` cannot start it) | M | low | follow-up (plans/17 row) |
| 8 | Bun binary as default install | none for idle (+24 vs Node+cap); one-shot +4 vs Node | — | — | revisit `PREFERRED` distribution with these numbers |
| 9 | Node SEA + V8 startup snapshot | startup only; `--build-snapshot` needs one CJS file with no open handles, our boot opens SQLite/sockets | L | H | DEFERRED |
| 10 | Rust/Go core | Codex idles at 28 MB, but a Bun thin client (9.6 MB) beats it per extra session | XL | — | REJECTED (plans reject a native core) |

## 4. Chunks

**A → flash-1** (`agent-mem-bench`): versioned memory bench. **B → flash-2** (`agent-mem-daemon`): supervisor leak fix.
**C → lead**: docs. A and B share no files.

### Do NOT touch

Other session: `apps/web/**`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`.
plans/rss.md executor: `apps/cli/src/main.ts`, `apps/cli/src/lkg/shim.ts`, `apps/cli/test/cli.system.test.ts`,
`bench/perf-budgets-2026-11-25/rss.ts`, `plugins/models/src/{anthropic,openai,openai-compatible}.ts`, `plugins/web-tools/**`,
`plugins/compositions/src/format.ts`. p-lazy-plugins: `packages/runtime/src/builtins.ts`, `packages/kernel/**`.
Lead: `plans/**`, `COMPARISON.md`, `verification/README.md` ledger column values.

## 5. Chunk A — `bench/memory/` + ledger + compare + periodic check

**A1 (test first).** New `verification/test/memory-ledger.test.ts` (`@effect/vitest`, unit project already collects
`verification/test/**`). Import `{ MemoryEntry, compareLedger, machineKey }` from `../src/memory/ledger.ts`. Cases:
1. baseline median 100, candidate 112 (same machine/scenario/variant) → one row, `regressed: true`, `deltaMb: 12`.
2. baseline 30, candidate 34 → `regressed: false` (below `minMb` 5 even though +13 %).
3. baseline 100, candidate 108 → `regressed: false` (below 10 %).
4. candidate on another `machine` → its row has `baseline: undefined`, `regressed: false`.
5. `Schema.decodeUnknownSync(MemoryEntry)` rejects a line without `footprintMb`.
Before: `pnpm exec vitest run verification/test/memory-ledger.test.ts` → FAIL (module not found). After A2 → 5 passed.

**A2.** New `verification/src/memory/ledger.ts`:
```ts
const Stats = Schema.Struct({ median: Schema.Number, min: Schema.Number, max: Schema.Number })
export const MemoryEntry = Schema.Struct({
  schema: Schema.Literal(1), at: Schema.String, commit: Schema.String, dirty: Schema.Boolean, version: Schema.String,
  machine: Schema.String, cpu: Schema.String, node: Schema.String, bun: Schema.optionalKey(Schema.String),
  load1: Schema.Number, scenario: Schema.String, variant: Schema.String, runs: Schema.Int, footprintMb: Stats, rssMb: Stats,
})
export const machineKey = (o: { model: string; memBytes: number; platform: string; arch: string }) => `${o.model}-${Math.round(o.memBytes / 2 ** 30)}gb-${o.platform}-${o.arch}`
export const compareLedger = (o: { ledger: ReadonlyArray<MemoryEntry>; candidate: ReadonlyArray<MemoryEntry>; pct?: number; minMb?: number }) => …
```
`compareLedger`: key = `machine|scenario|variant`; baseline = the newest ledger entry for that key whose `commit` differs
from the candidate's; `regressed = d > minMb && d > baseline.median * pct / 100` on `footprintMb.median` (defaults 10, 5:
footprint noise measured ±3 MB at idle, ±15 MB mid-turn). Returns rows `{ key, baseline?: number, current: number, deltaMb, regressed }`.

**A3.** New `bench/memory/mock-llm.ts`: `startMockLlm({ turnMs, chunks })` → `Effect<{ url }, never, Scope>`, binds with
`makeNodeHttpServer({ port: 0, host: '127.0.0.1' })` (import `../../packages/transport/src/index.ts`; no `node:*`).
Routes (port `/tmp/mem-compare/tools/mock-llm.mjs`): `POST …/chat/completions` (stream → `data: {choices:[{delta:{content}}]}`
every `turnMs/chunks`, final chunk with `finish_reason:'stop'` + `usage`, then `data: [DONE]`; non-stream → one JSON);
`POST …/messages` (Anthropic: `message_start`, `content_block_start`, `content_block_delta` × n, `content_block_stop`,
`message_delta`, `message_stop`); `POST …/responses` (`response.created`, `…output_item.added`, `…content_part.added`,
`…output_text.delta` × n, `…output_text.done`, `…content_part.done`, `…output_item.done`, `response.completed` with usage);
`GET …/models`. Use `HttpServerResponse.stream(stream, { contentType: 'text/event-stream' })`.

**A4.** New `bench/memory/sample.ts`: `sampleTree(pid)` → `{ footprintMb, rssMb, procs }`: walk `pgrep -P` recursively,
per pid `ps -o rss= -p` and `footprint -p`, parse `/Footprint:\s+([\d.]+)\s+(B|KB|MB|GB)/u`, sum. `window({ pid, seconds })`
→ one sample per second (`Effect.sleep('1 second')` between samples is a sampling interval, not a wait-for-state).

**A5.** New `bench/memory/scenarios.ts` + `run.ts`. Fresh `MAOCODE_HOME` per run (shared homes log SQLite lock warnings).
Config written per home: `{ "plugins": { "builtin": { "models": { "config": { "accounts": [{ "id": "mock", "provider":
"mock", "apiKey": "secret:MOCK", "baseUrl": "<mock>/v1" }] } } } } }` + env `MAOCODE_SECRET_MOCK=mock`; serve scenarios add
`"server": { "host": "127.0.0.1", "port": 0, "expose": ["threads.create","messages.send","agent.run","runs.get"],
"tokens": [{ "token": "secret:BENCH", "participant": { "id": "bench", "kind": "human" } }] }` + `MAOCODE_SECRET_BENCH`.
Scenarios (variant `node` = the command line the shipped shebang runs: read flags from line 1 of `mao.mjs`; `bun-binary` when
`mao-bun-bytecode` exists):
1. `oneshot.version`, `oneshot.threads-list`: `/usr/bin/time -l -o <file> <cmd> …`, parse `(\d+)\s+peak memory footprint`
   and `(\d+)\s+maximum resident set size` (bytes).
2. `repl.idle`: `<cmd> --profile minimal repl --model mock/mock`, stdin pipe (verified: piped stdin starts turns), wait for
   `mao ›` on stderr, then `window` 10 s from prompt +20 s → median.
3. `repl.turn`: same process, write `say hi\n`, wait for `token0` on stdout, `window` 10 s → median/max.
4. `serve.idle` / `serve.turns-3` / `serve.turns-10` / `serve.after`: `<cmd> serve`, read the URL line, `POST /invoke/
   threads.create` → `messages.send` (`parts: [{ _tag: 'Text', text }]`) → `agent.run` (`{ threadId, wait: false, model:
   'mock/mock' }`) N times, `window` 10 s from +3 s; `serve.after` = 1 sample 15 s after the stream ends.
5. `--harnesses` only (skip each whose binary is missing; variant = `<name>@<--version>`): pi, codex (`--no-daemon`),
   claude, opencode, dsh — idle and mid-turn via `script -q /dev/null <cmd>` as the PTY, configs exactly as §1 (never the
   user's dirs). Mock turn 30 s, 60 chunks.
`run.ts` flags: `--dist <dir>` (default `/tmp/mao-memory/dist`; missing `mao.mjs` → fail with hint `node apps/cli/build.ts
--out-dir <dir>`), `--runs` (5), `--only <prefix>`, `--harnesses`, `--out <file>` (entries JSONL), `--record` (append to
`bench/memory/results/ledger.jsonl`). Each entry is a `MemoryEntry`: `commit` = `jj log -r @ --no-graph -T 'commit_id.short(12)'`
(if `@` empty, `@-`; `dirty` = `@` non-empty), `version` = `<cmd> --version`, `machine` from `sysctl -n hw.model hw.memsize`.
Kill only the pids you spawned (scope finalizers, `SIGKILL` for the REPL).

**A6.** New `bench/memory/compare.ts`: `--ledger` (default the committed file), `--candidate <entries.jsonl>`, `--pct`, `--min-mb`;
prints `key | baseline | current | Δ MB | REGRESSED?`; exit 1 if any row regressed.

**A7.** Seed the ledger: `node apps/cli/build.ts --out-dir /tmp/mao-memory/dist && node bench/memory/run.ts --runs 5 --record`
(+ `--harnesses` once). Commit `bench/memory/results/ledger.jsonl` (results ARE committed here: keyed by commit+machine).

**A8.** `verification/src/checks/memory.ts`: `export const memoryLedger: Check = { id: 'memory/ledger', title: 'Memory per scenario
stays within 10 % / 5 MB of the last recorded commit on this machine', cost: 'none', slow: true, ledger: 'X-MEM', requires:
{ platforms: ['darwin'], binaries: ['footprint', 'pgrep'] }, run }` — `run` builds into `Commands.tempDirectory`, runs
`run.ts --runs 3 --out <tmp>/c.jsonl`, then `compare.ts --candidate <tmp>/c.jsonl`; exit 0 → `Checks.passed(<table tail>)`, else
`CheckFailure` with hint `node bench/memory/run.ts --record after a deliberate change, with the reason in the change description`.
Register in `verification/src/checks/index.ts` after `smoke`. Add a row to the checks table in `verification/README.md`.

**A9.** `bench/memory/README.md`: metric (footprint vs RSS), scenarios, how to run/record/compare, thresholds and why.

## 6. Chunk B — supervisor exits when its home is gone

**B1 (test first).** `plugins/processes/test/processes.system.test.ts`, new `it.live('exits when its home is deleted', …,
30_000)`: `installation` → `kernelWith(home)` → `processesStart` a `printer` → read pid from `readRegistration(fs, home)`
→ `fs.remove(home, { recursive: true })` → poll `(yield* Host).isAlive(pid)` with `Schedule.spaced('100 millis')` up to
10 s → `assert.isFalse(alive)`; also assert the printer's group is gone (`isGroupAlive(started.pid)`). Wrap in
`Effect.ensuring(shutdown(kernel))`. Before B2: FAIL (supervisor alive). Show it: `pnpm exec vitest run
plugins/processes/test/processes.system.test.ts -t "home is deleted"`.
**B2.** `plugins/processes/src/supervisor/daemon.ts` in `poll` (≈L405): replace `fs.readDirectory(paths.control).pipe(
Effect.orElseSucceed(…))` with a read that, on failure, checks `fs.exists(paths.root)`; when false, `log` is skipped (dir gone)
and `Deferred.succeed(shutdown, undefined)`; keep the cleanup finalizer (it interrupts sessions → kills children). Also on each
sweep (`sweepEveryMs`), `control.lockedPid !== host.pid` → shutdown (another supervisor took over or the lock vanished).
**B3.** After B2 the test passes; run the whole file alone: `pnpm exec vitest run plugins/processes/test` → 0 failed.
**B4.** Report (do not kill other agents' daemons): `pgrep -f supervisor/daemon.ts | wc -l` before/after running
`pnpm exec vitest run apps/cli/test/w1.system.test.ts` twice — expect no new survivors.

## 7. Chunk C (lead) — docs
1. plans/03-harness.md budgets: add rows `3 concurrent threads (serve) footprint` and link `bench/memory`; record §1 table.
2. COMPARISON.md: a memory row (table §1). plans/15: Codex daemon backlash as the lesson for option 5.
3. plans/17: `X-MEM` (A8), options 5/6/7 as open items; distribution `PREFERRED` note (option 8).

## 8. Done criteria
1. `pnpm exec vitest run verification/test/memory-ledger.test.ts plugins/processes/test` → 0 failed.
2. `node bench/memory/run.ts --runs 1 --only repl.idle --out /tmp/x.jsonl && node bench/memory/compare.ts --candidate /tmp/x.jsonl` → table, exit 0.
3. `node verification/src/main.ts --only memory/ledger` → passed (or skipped off macOS).
4. `node --run typecheck`, `node --run lint` (knip: no unused exports; no `node:*`), `node --run fmt:check` → clean.

## 9. Traps
1. `node --run`, not `pnpm run`; args after `--`. 2 s default test timeout: B1 sets 30 s; under load rerun alone.
2. footprint of a fresh Node REPL drops 30–70 MB after the first major GC: sample a window (median), never one instant.
3. First launch of opencode/claude in a new config dir is heavier (336 / 168 MB: provider install, onboarding): warm up once.
4. `dsh web` opens a browser unless `--no-open`. Codex ≥0.157 needs `--no-daemon` (the nix package has no daemon package).
5. Bench runs share the machine with agents: record `load1`; compare only same-machine entries.
