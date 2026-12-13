# psychoscript as a code-mode backend (2026-12-05)

Question: the owner asked to investigate [anomalyco/psychoscript](https://github.com/anomalyco/psychoscript) for code
mode. Is it better than `plugins/codemode`'s sandbox on a dimension that matters, and if so, how does it land?

Verdict: **ADAPT**, as an opt-in second backend of `code.run` behind a setting, default unchanged. It removes the
per-program process boot (≈170 ms → ≈0.5 ms here), has no network by construction, runs on any JS engine (workerd
included), and its maintainers already ship it under OpenCode's code mode. It is not a drop-in replacement: it is
three weeks old on npm, its isolation is a language subset inside the host process (no heap cap), and it runs plain
JavaScript only.

## What it is

Read at `fe37f22` (2026-12-04, `dev`), npm `psychoscript@0.12.0`; cloned into the scratch `.tmp/psychoscript`, nothing
run from the clone.

1. **A confined, resumable JavaScript interpreter** written in TypeScript: acorn parses, a compiler emits bytecode, a VM
   runs it. Strict-mode modern JS (async, generators, classes, destructuring), built-ins incl. `JSON`, `Map`, `URL`,
   `TextEncoder`, `Buffer`. Not supported: TypeScript syntax, `eval`/`Function`, `Proxy`/`Reflect`, prototype
   mutation, private `#x`, timers, `fetch`, `Intl` (README "Not supported"). test262: 19,802 of 22,469 kept files pass,
   2,667 skipped as known gaps (README "test262").
2. **Tool-call model.** The host passes `globals`: `Host.fn(f, { type: 'sync' | 'async', idempotent })`,
   `Host.namespace({ keys, resolve })` for lazy catalogs (`api.fs.read`), `Host.fail(kind, message, suggestions)` for a
   catchable typed error, `Host.observe` for before/after hooks, `Host.durableFn` for work that outlives a suspend.
   Arguments and results cross as JSON-like copies. A result is `{ ok, value | error: { kind, message, location,
   suggestions }, logs, warnings, metadata }` — the same shape `code.run` already returns.
3. **Suspend and resume.** `program.suspend()` → `toBytes(state)` → `runtime.resume(fromBytes(bytes))` in another
   process; an in-flight call re-runs on resume only if marked idempotent. Snapshots are checked against the build hash.
4. **Limits.** `timeoutMs` (active time, checked between VM steps; the VM yields the host event loop every slice via
   `setImmediate`, `src/runtime/driver.ts`), `maxOutputBytes`, `maxValueDepth`, fixed caps (string 2^24, array 10M,
   10k pending promises). **No memory or step limit** beyond those caps; one regex match cannot be interrupted.
5. **APIs.** Promise API and `psychoscript/effect` (Effect `^4.1.0` optional peer, same major as our pin). One runtime
   dependency (`acorn`). `dist/` is 1.6 MB. A Rust port (`rust/`) claims 34× faster start; not evaluated.
6. **Licence and maturity.** MIT (Anomaly). First npm publish 2026-11-17, 17 versions by 2026-12-05 (0.0.0 → 0.12.0),
   ~50 commits in the last three days alone: fast-moving, pre-1.0, API churn expected. OpenCode's
   `packages/codemode` (`~/.references/opencode` `01328b65e`) depends on `psychoscript@0.3.0` — the "pure interpreter"
   our codemode README's Background cites is this package, now extracted.

## Isolation model, side by side

| Dimension        | notrecode `code.run` today                                                                       | psychoscript                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Boundary         | Separate `node --permission` process + fresh `vm` context, stdio JSON protocol decoded by Schema | Language subset in the host process; no ambient globals exist to reach                                  |
| Escape needs     | A V8-context escape, then the Node permission model (no fs/child/worker), then a socket object   | A bug in psychoscript's VM or built-ins (pure TS on the host's V8); a hit lands in the server's process |
| Network          | Not blocked on Node 24 without an OS `wrapper` (README threat model)                             | Absent by construction: no `fetch`, sockets or module loader; only host functions                       |
| Memory           | `--max-old-space-size` per child                                                                 | None; per-value caps only. A program can grow the host heap until `timeoutMs`                           |
| CPU              | Own process; `while(true)` killed at the limit                                                   | Time-sliced on the host loop; killed at `timeoutMs`; a pathological regex blocks the loop               |
| Language         | Full JS + TypeScript stripped in the child                                                       | Plain JS subset; TS must be stripped first                                                              |
| Runs on          | Node only (process spawn)                                                                        | Node, Bun, browsers, workerd (no process, no `node:*`)                                                  |
| Approval parking | Kill the child, replay journal on re-run                                                         | Same journal works; native suspend/resume could replace replay later                                    |

Owner decision recorded for this note: code mode without a network sandbox follows configuration, with no refusal or
extra friction by default. A psychoscript backend makes the question moot for its runs (nothing to sandbox), so it
needs no network setting at all.

## Measured

`node verification/bench/psychoscript-codemode/main.ts --runs 10` (`verification/bench/psychoscript-codemode/main.ts`, this change): Apple M4,
macOS, Node 24.11.1, psychoscript 0.12.0 from `.tmp/psychoscript-npm`, load average **26–27** (the owner's machine
busy), so read the spread. Two runs back to back; median (min) in ms.

| Row                                                     | run 1            | run 2            |
| ------------------------------------------------------- | ---------------- | ---------------- |
| sandbox, `return 1` (child per program)                 | 238 (150)        | 171 (144)        |
| sandbox, 10 sequential `api` calls                      | 191 (145)        | 171 (144)        |
| psychoscript warm runtime, `return 1`                   | 0.57 (0.23)      | 0.42 (0.21)      |
| psychoscript warm runtime, 10 sequential calls          | 0.59 (0.23)      | 0.53 (0.18)      |
| psychoscript cold in-process: import + make + first run | 379 (302 import) | 317 (233 import) |
| psychoscript in a fresh `node -e`, 10 calls             | 298 (196)        | 229 (207)        |

1. **Per program, warm: ~300× less.** 10 tool calls cost ~0.5 ms in psychoscript against ~170 ms of child boot. The
   calls themselves are noise in both (the sandbox's 10-call row equals its `return 1` row).
2. **Cold, it is worse.** Importing psychoscript costs 230–300 ms once per process (loaded while this Mac was busy;
   compile cache not enabled for it), and a fresh `node` per program running psychoscript is slower than today's
   sandbox. The win exists only with a long-lived runtime: in the server process, or one warm child reused across
   programs. Lazy import keeps it free when codemode is off (golden rule 10).
3. **Compute is ~12× slower than V8** (one probe, `fib(22)`: 29.8 ms vs 2.45 ms, scratch script, same machine). Code
   mode programs are glue between tool calls, so this rarely matters; a CPU-heavy program should use a tool.

## Against the decided pi-fabric ideas (plans/work/r19-research.md item 10)

1. **Pre-started sandbox** (`DECIDED`: behind a setting, off until a bench shows the win). psychoscript changes its
   cost model: a warm child was blocked by "reusing a process weakens isolation between programs" (codemode README
   Open 4). psychoscript gives each run fresh globals and bindings and reuses built-ins only when the previous run
   left them untouched (README "Reusing built-ins"), so **one warm child running psychoscript** keeps the process
   boundary (permission model, heap cap) and drops the per-program boot. That is the variant to bench next.
2. **Read-only speculative calls.** `runtime.compile(code)` returns `script.ast` and `script.globals`, parsed once and
   cached: the scanner that finds literal-argument calls to read-only operations can read that tree instead of a
   second parser. OpenCode's `codemode/scan.ts` already does this on psychoscript's `parseProgram`.

## Adopt / adapt / reject log

| Item                                            | Source                             | Verdict  | Why                                                                                                                                                | Where it lands                        |
| ----------------------------------------------- | ---------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| psychoscript as a `code.run` backend            | `src/index.ts`, README, npm 0.12.0 | `ADAPT`  | Removes the boot, no network, portable to workerd (plans/15 PI1, row 18); keep today's backend as default until evals and a soak prove it          | `plugins/codemode`, setting `backend` |
| Replace the process sandbox outright            | same                               | `REJECT` | Pre-1.0, no heap cap, in-process escape surface; golden rule 15 is kept by one `ProgramRequest → ProgramOutcome` contract with two implementations | —                                     |
| Native suspend/resume for approval parking      | README "Suspend and resume"        | `DEFER`  | The replay journal works and is tested; reopen when a program must resume across a server restart mid-call (golden rule 14)                        | `plugins/codemode/src/journal.ts`     |
| `Host.namespace` for deferred catalogs          | README "Host functions"            | `ADAPT`  | Maps `api.<ns>.<op>` lazily to the allowlist, with `Host.missing` suggestions for a mistyped op                                                    | psychoscript backend                  |
| `script.ast` / `script.globals` for speculation | README "Reusing built-ins"         | `ADAPT`  | One parse feeds the read-only speculation scanner (r19 item 10.2)                                                                                  | after the backend lands               |
| Rust port                                       | `rust/README.md`                   | `REJECT` | A native addon per platform breaks "runs anywhere"; revisit if a WASM build ships and its start time is measured                                   | —                                     |

## Plan (if the owner agrees)

Each slice is one revision with a failing-first test; nothing changes for a user who does not set the option.

1. **Bench** (this change): `verification/bench/psychoscript-codemode/main.ts`, psychoscript passed by path, not a dependency.
2. **Backend seam.** `CodemodeSettings.backend: 'process' | 'psychoscript'` (default `process`). Both backends
   implement the existing `ProgramRequest → ProgramOutcome` of `src/sandbox.ts`; `code.run`, the allowlist, call cap,
   journal and guards stay single. `psychoscript` pinned exact in `plugins/codemode/package.json` and imported lazily
   on first use. Proof: `sandbox.system.test.ts` runs its escape and limit cases against both backends (no `process`,
   `require`, `fetch`, `eval`, `Function`; `while(true)` → `Timeout`; log/result caps; typed `OperationError`).
3. **Mapping.** `api` as `Host.namespace` over the allowlist; each call → `request.call` with `Host.fail(tag, message,
   hint)` for operation errors; `timeoutMs`, `maxOutputBytes`, `maxCalls` (counted in the host function); logs from
   the result. TypeScript: strip types before `compile` — open decision below.
4. **Warm child placement.** `backend: 'psychoscript'` + `placement: 'in-process' | 'child'`: the child variant keeps
   one pre-started `node --permission --max-old-space-size` process running psychoscript programs one at a time (the
   decided r19 pre-started sandbox). Bench both against today; record idle memory.
5. **workerd.** The same backend inside a Durable Object closes plans/15 PI1 / row 18 without QuickJS.
6. **Default flip** only after `verification/evals/` and a week of opt-in use show no regressions.

Landed 2026-12-05 (slices 2–4, owner-decided): `codemode.backend: 'process' | 'psychoscript'`, psychoscript only inside
the sandbox child (never the server process), plain JavaScript programs, behind the one `ProgramRequest → ProgramOutcome`
contract; `test/backends.system.test.ts` runs the same cases on both. The warm child is `codemode.prestart`, one
single-use child at a time; numbers in `verification/bench/codemode-prestart/README.md`. Open decisions 1 and 2 are answered by that
change: plain JavaScript, child placement only.

## Open decisions

1. TypeScript stripping for the psychoscript backend: prompt for plain JS (OpenCode's choice: TS declarations, JS
   programs), or strip in the host (`node:module` is banned in plugin code; `amaro` is a new dependency), or strip
   in the warm child (slice 4 only).
2. In-process placement exposes the server's heap and process to an interpreter bug; is `child` the only placement
   offered, with `in-process` limited to workerd where the isolate is the boundary?

Unverified: the Rust port's numbers; psychoscript's behaviour under hostile programs beyond its README and tests;
idle memory of a warm psychoscript child; the import cost with Node's compile cache enabled.
