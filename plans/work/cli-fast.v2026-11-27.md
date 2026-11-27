# CLI startup: what makes `mao` slow, what others do, and the ranked path to <150 ms

Measured 2026-11-27, Apple M4 24 GB, Node 24.11.1 (`/usr/bin/time -l`: retired instructions; wall time is only
indicative at load 20–47, so every comparison below alternates the two sides in one run). Baseline table:
`apps/cli/bench/perf-2026-11-27.md` (0/10 commands under 150 ms; `--version` 0.29 G / ~200 ms, `threads list` 2.26 G / ~1 s,
`status` 2.75 G). Box: one `thread` + warm project-manifest (`--help` once), scratch `MAOCODE_HOME`, split bundle
(`node apps/cli/build.ts --no-binaries --no-web`), no V8 cache unless stated.

## 1. Where the time actually goes (this checkout, re-measured today)

| Measurement | Result | Reading |
|---|---|---|
| `node --version` (bundled) | **291 M instr / ~200 ms** | 269 M is Node boot itself: `node -e 0` is 263–281 M / 33–45 ms. A Node CLI cannot answer `--version` in <150 ms except by cutting Node's own boot. |
| `threads list`, in-process | 1 990–2 060 M / 0.8–1.5 s | the manifest load lands at 0.6–1.8 s of wall in this same build (`probe manifest`), the op itself is 5 ms |
| `status`, in-process | 2 394 M / 4–9 s (load) | |
| `bun --compile --bytecode` binary, same tree (macOS) | `--version` **219 M / ~70–200 ms**; `threads list` **1 42 1 M / 0.87 s**; `status` **1 06 3 M / 0.88 s** | −30 % instructions and −60 % wall against Node on `status`; still ≫ 150 ms |
| same binary, CachyOS AMD Ryzen 5 2600, load 10 (SMALLNESS warning: not an M4) | `--version` **~69 ms**; `threads list` **~375 ms**; `status` **~332 ms** | the first measured **<150 ms** result (`--version`); a read is 375 ms on 6-year-old cores, so on M4 cores (~2×) ≈ 190 ms |
| `NODE_COMPILE_CACHE` on the split bundle (`threads list`) | 2 002 → 1 999 M (median), wall 1.0 → 0.67 s | **no instruction win** (a 2.49 G first-run outlier), wall moves only because the loader's sync `readFileSync`+compile of each chunk disappears; 2.4 MiB cache per tree |
| module registry of the bundle | `NodeServices` chunk 341 KiB, `start` chunk 140 KiB; 9 static imports of `node:*` in `NodeServices` alone (os, readline, crypto, child_process, stream, fs, path, url) | the Node bootstrap is Node's own: no flag removes it |
| t3code "CLI fast paths" precedent (`~/.references/t3code/apps/server/src/binMain.ts:4-56`) | dispatch of `acp-mcp-bridge`/`acp-mcp-call` before the CLI graph ("seconds of evaluation") loads | same idea as our argv fast path; it is why their CLI is usable at all |
| a worker-per-call thin client (union of probe module + formatter, `import()` per call) | simulated: in-process 206 M + that graph ≈ 380 M / +150 ms | the import machinery for a handful of modules is ~4× their evaluation; **a fetch-based thin client is not cheaper than the local boot** |
| one-shot daemon read against a warm project (`POST /invoke/threads.list?project=…`) | 7–35 ms server-side (curl, load 39) | the daemon side is free; the cost is entirely the client's Node boot |

Conclusion: today's `mao <read>` pays (1) Node boot 265 M / ~40 ms, (2) loading the generated-command tree **and its import
graph before the command runs** (`.6–1.8 s` of wall on this box, 2.0 G instructions total), (3) the kernel boot and op
(≈ 5 ms of work). Nothing in the list needs the runtime at all: it reads `threads`/`status` from a kernel the shared
server already hosts.

## 2. What the alternatives do (sources in this workspace / home)

| Product | Startup strategy | Reusable for us |
|---|---|---|
| **opencode** `~/.references/opencode` @ `01328b65e` | Bun `--compile --bytecode` (`packages/cli/script/build.ts:185-215`, `bytecode: true`, `--smol`), `bin/opencode.cjs` is a 20-line launcher that spawns the platform binary; every command is a **lazy handler** (`import("./commands/handlers/…")` in `packages/cli/src/index.ts:100-143`) so the command table costs nothing; long-lived work goes to a background service and clients talk HTTP (`packages/client/src/service-probe.ts`, `service-contender.ts`); a **Rust client** (`packages/cli-rs`: "a client of the TypeScript server and talks to it over HTTP", `crates/cli/src/parse.rs:64`) | yes: bytecode binary (we already build it), lazy handlers, and the Rust-client direction for sub-100 ms |
| **pi** `~/.references/pi` | `packages/coding-agent/src/main.ts:677` answers `--version` after only `parseArgs`; heavy commands lazy-load (`extensions/mcp/cli.lazy.ts`); `scripts/check-entry-graphs.mjs:1-12` makes each entry's **module-graph size a commit-time budget** ("one stray `export *` … ~37 MB of evaluated module graph") | yes: graph budgets in CI (our `narrow-boot.test.ts` checks the plan, not the graph) |
| **t3code** `~/.references/t3code` | `apps/server/src/binMain.ts`: fast-path subcommands dispatch before the CLI graph; `apps/server/src/cliCompileCache.ts:8-34` `module.enableCompileCache()` guarded by `node:sea isSea()` | yes, as the cheap mitigation, not the fix |
| **Codex** `~/.references/codex/codex-rs` | native Rust CLI | out of scope (we are plugin-first); see the Rust-client row |
| **Claude Code** `~/.references/claude-code` | no source published (binary install); cannot cite a technique | — |
| **DSH / dshx** `~/dev/dshfiles` | `scripts/launcher-config.mjs:147-151` sets `NODE_COMPILE_CACHE` for every Host start ("halves boot: 5–6 s to about 2.5 s with the web profile"); `tooling/dshx/docs/guides/build.md` keeps builds/generations, no CLI snapshot | only the env knob, same as t3code |

Node tooling on this machine: t3code pins `node 26.13.1` and packages with `postject` for SEA
(`~/.references/t3code/scripts/package.json:34`) but its CLI runs as a plain Node script.

## 3. Techniques, measured (prototypes in this session)

| # | Technique | Measured (this machine) | Feasibility for `mao` |
|---|---|---|---|
| T1 | **Bun `--compile --bytecode`** of the existing split bundle (`apps/cli/build.ts:125-131`) | macOS M4: `--version` 219 M (vs 291 M Node), `threads list` 1 421 M / 0.87 s (vs 2 000 M), `status` 1 063 M / 0.88 s (vs 2 394 M). Linux x64 cross-build from the cached `~/.bun/install/cache/bun-linux-x64-v1.4.2` ran on `cachyos-x8664-alex`: `--version` **69 ms**, `threads list` **375 ms**, `status` **332 ms** at load 10 | **ships today** (already the default artifact); fixes `--version` everywhere and takes a read to ~190 ms (M4 estimate) — close, not there |
| T2 | **Node `module.enableCompileCache()` / `NODE_COMPILE_CACHE`** on the split bundle | 2 002 → 1 999 M instructions, no CPU win; wall gain comes from the loader's sync reads, ~2.4 MiB written per checkout | no-op for CPU; enables default cache *writes* on every start (t3code/DSH accept that); keep opt-in |
| T3 | **Node SEA + startup snapshot** (`node --build-snapshot`, loader outside the blob) | a snapshot blob runs at **283–295 M instructions** (≈ an empty `node -e 0` of 263–281 M) and can `require('node:fs'/'node:crypto')` and ESM-`import()` user files. But **nothing user-land can be `require`d while building it**: Node 24.11.1 `requireForUserSnapshot` rejects every resolved file (`Cannot find module …`, ESM or CJS, relative or absolute) — only builtins work; the real entry, `effect/` included, fails | **blocked** on Node 24.11.1; would save ~40 ms of module evaluation at most, not the 2 G instruction tree; re-check on Node 26 (t3code's pin) |
| T4 | **Attached-client fast path** (new) — answer a generated read from the running shared server without booting the kernel: slot is *computed* (`buildKey` + `envKey` → `<home>/servers/<build>-<envKey>/server.json`, one read + one token read), one `POST /invoke/<id>?project=<canonical>`, then print the daemon's encoded answer (one line). Implemented in `apps/cli/src/exposed/{fast,probe,commands}.ts` + `cli.ts` (harness: `runCli` plans the command from the real tree, `callGenerated` prints the answer, `--yes`/undeclared flags/destructive/hand-written commands fall back in-process) | **works, no runtime boot**: `answer=some at 80–326 ms` process uptime (daemon seeded with the project), identical output to `--json`, `--safe`/`--help`/bad flags fall back to the in-process path. **But the *whole* `threads list` still measures 1 999–2 054 M / 0.2–0.5 s** because the generated-command tree and its Effect/NodeServices chunks are still loaded before the answer (manifest probe: 0.6–1.8 s lands on either path), i.e. the client must stop loading the runtime graph, not just avoid booting it | **the direction**, but it only pays once step 2 below removes the graph from the client |
| T5 | **Lazy one-shot graph** (`profile.ts` capability entries with `load:`, `runtime/builtins.ts` importing settings/contracts only) | not re-measured here; `plans/20`/`.tmp/plans/lazy-boot.md` measure −1 G est. for `threads list` (−265 modules), narrow boot today −530 M (−26 %) | needed by T4 and T6; measurable in a follow-up |
| T6 | **Native thin client** (Rust/Go; the opencode `cli-rs` + `crates/mini` precedent) that answers `--version` and read-only queries over the existing `POST /invoke/<id>` (no Node at all) | not built; estimate from today's numbers: process start ≈ Node boot's 265 M replaced by a static binary's ~5–15 ms, + 1 socket round trip (7–35 ms locally) | **the only route that clears 150 ms for reads on every machine**; needs the daemon (T4's resolution logic, 200 lines) and re-implements rendering for the answered commands |
| T7 | **Avoid top-level schema construction** | not isolated here; every generated command already plans its own subtree, and the remaining top-level cost is inside `NodeServices`/`effect` evaluation | no separate lever worth its own change |

## 4. Ranked plan to `<150 ms`

1. **Ship nothing new for `--version` — it is already 69 ms on the Bun binary** (T1). Keep the Node bundle's argv fast path
   for `npx`/dev installs; note the floor: a Node `--version` cannot beat ~200 ms on this machine.
2. **Lazy one-shot graph** (T5 + T3-style split): `profile.ts` and `runtime/builtins.ts` load capability entries only when a
   command needs them, so `mao threads list` never evaluates `NodeServices`/`plugin-host`/`agent-loop` for a read.
   Target: `threads list` from source 2.0 G → ≤ 0.8 G. This is the prerequisite for 3 and 4, and it pays for every channel.
3. **Thin client over the shared server, as a pre-parse fast path** (T4, prototyped here): `runCli` (or `main.ts` for a
   named allowlist of read verbs) resolves the slot by computation and one POST, prints the daemon's answer, and exits.
   With 2, the process only loads `main.ts` + the resolution module + `fetch`. Expected on a warm project: 265 M (Node) + ~40 M
   + 7–35 ms round trip ≈ **90–130 ms** — and the daemon must host the project (first call after `mao serve` boot pays one
   boot there instead of here). Falls back in-process for every refusal today (no `attach`, no daemon, another build,
   hand-written command, undeclared flag).
4. **Native thin client** when 2+3 are shipped: a small Rust/Go `mao` front end for `--version` and the read verbs over
   `POST /invoke/<id>`, exactly what opencode moved to (`packages/cli-rs/README.md:5-9`). Static binary ~5–15 ms + round
   trip = **< 50 ms** reads; keep the Node/Bun CLI for turns, REPL and `serve`.
5. **CI guard, cheap**: pi's entry-graph budget (`check-entry-graphs.mjs`) as a test next to `narrow-boot.test.ts`, and
   `NODE_COMPILE_CACHE` kept opt-in (T2 measures no CPU win, so it is not a fix).

Not on the path: Node SEA in Node 24.11.1 (T3 blocked, and worth only ~40 ms), a `WebSocket`/SDK-based thin client (T4
measured: SDK startup costs more than Node boot), and any "cache the operation output" idea (calls can change state).

## 5. Evidence and reproduction

- Baseline table: `apps/cli/bench/perf-2026-11-27.md`; re-measure with `node apps/cli/bench/perf-2026-11-27.py …`.
- This session's numbers: `/usr/bin/time -l` medians of 3–7 alternating runs; the bundled binary
  (`bun build --compile --minify --bytecode --format=esm`), the Linux one cross-built from
  `~/.bun/install/cache/bun-linux-x64-v1.4.2` and run over SSH on `cachyos-x8664-alex`.
- Prototypes were reverted from the workspace (backlog rule: commit only measured wins): the fast-path harness
  (`exposed/fast.ts`, `exposed/probe.ts`, `commands.ts` planner, `cli.ts` wiring) is described above and its measured
  outcome (T4) is the reason it is not a commit yet; the Bun binary is `apps/cli/build.ts` and the Linux numbers come from it.
- `Verified`: `bun build --compile … --target=bun-linux-x64` + `scp` + repeated timed runs → 69 / 375 / 332 ms (load 10);
  `node --build-snapshot` → blob runs at 283–295 M, every user-land `require` while building fails on Node 24.11.1.
- `Unverified`: the M4 wall time of an attach read once step 2 lands (the prototype's 0.2–0.5 s includes the graph it does
  not remove); any Linux/arm64 numbers for reading tasks other than the three measured.
