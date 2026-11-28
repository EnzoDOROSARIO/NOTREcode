# Perf hunt: per-event I/O, repeated derivation, leaks

A hunt for the three kinds of cost a perf audit found on 2026-11-28 (SQLite fsynced per streamed chunk, tool JSON Schemas
rebuilt per model call, a retired plugin generation pinned by a stream opened at setup) — looking for **more of each kind**
at different sites. Machine: Apple M1, macOS, Node 24.21.0, one worktree, `pnpm install --frozen-lockfile --prefer-offline`.

```sh
node --expose-gc bench/perf-hunt/reload-defect-map.ts 40
node bench/perf-hunt/attention-ledger.ts 200 100
node bench/perf-hunt/preset-catalog.ts 50 20
node bench/perf-hunt/code-declarations.ts 10 4 20
node bench/perf-hunt/decisions-write.ts 2000
```

Each script prints one JSON line and never asserts on time. `bench/*/*.ts` is already a knip entry, and nothing here
imports `node:*`: the benches use `@effect/platform-node` and reach the process global only through what they need.

## Fixed here

| # | Kind | Finding | Before | After | Bench |
| - | ---- | ------- | ------ | ----- | ----- |
| 1 | leak | `plugin-host` keeps one defect counter per plugin **version** (`id@version`) and every reload of a changed plugin is a new version, so the map grew by one key per save for the life of the process | 40 entries after 40 reloads | 1 | `reload-defect-map.ts` |
| 2 | leak + poll | `processes` attention ledger is keyed by process name and only ever grew; the 1 Hz scan then `stat`s every entry it has ever held | 200 entries, 200 stats per pass | 100 entries, 100 stats per pass (a stopped process is forgotten, a vanished log is dropped, the ledger is capped at 256) | `attention-ledger.ts` |
| 3 | derivation | `agent-presets` re-read and re-decoded every preset file on every `agentPresets.resolve` / `list` / `find` (turn start, `agent.tools`, the CLI) through a plain `Effect` | 1.1 ms per load at 10 presets, 5.4 ms at 50, 136 ms at 200, per call | one load per generation (locations key), invalidated by this plugin's own writes | `preset-catalog.ts` |
| 4 | derivation | `codemode`'s `code.api` rebuilt the TypeScript declarations of every allowed operation on each call, next to the `makeCache()` that already caches that exact derivation per generation | 2.37 ms per call at 40 operations | 0.002 ms (cache hit) | `code-declarations.ts` |
| 5 | per-event I/O | `observability` decisions wrote one autocommit `INSERT` per verdict plus a retention `DELETE` per batch, with no transaction (the trace store next door uses `sql.withTransaction`) | 253-281 ms per 2000 verdicts (126-140 ms/1000, three samples), and a rejected insert left its neighbours committed | 31-32 ms per 2000 (15-16 ms/1000), all-or-nothing | `decisions-write.ts` |

Each fix is one commit, comes with a test that fails before it, and leaves the semantics unchanged except where the
finding says otherwise (a write behind the plugin now waits for the next generation, which is what "cached per
generation" means).

Tests:

1. `packages/plugin-host/test/defect-retention.test.ts` — 3 reloads of a plugin that throws: one counter per served
   version, and none for a version a reload replaced.
2. `plugins/processes/test/attention.test.ts` — a missing log is dropped by the scan, `forget` removes a stopped
   process, 300 tracks leave 256 entries.
3. `plugins/agent-presets/test/agent-presets.test.ts` — a preset file written behind the plugin is invisible until the
   next generation, while a create through the plugin is visible at once.
4. `plugins/codemode/test/declarations.test.ts` — two `code.api` calls with the same operation set share one generated
   declaration set; a different set does not.
5. `plugins/observability/test/decisions.test.ts` — a trigger that rejects one row of a three-row batch leaves zero
   rows, not the two before it.

## Found, measured, not fixed

Ranked by what they cost per unit of work. "per model call" means once per `assemblePrompt`, and a step assembles one
to three times, so multiply by the step count of a turn.

| # | Kind | Finding | Evidence | Cost unit |
| - | ---- | ------- | -------- | --------- |
| 1 | I/O | Every streamed text/reasoning token is published to the event bus, and the default (`sqlite`) bus turns each one into an `INSERT` of its own, awaited on the model's stream loop | `plugins/agent-loop/src/turn.ts:346` → `plugins/events-bus/src/sqlite.ts:64`; `plugins/agent-loop/src/engine.ts:56` awaits `onText` | per streamed chunk |
| 2 | I/O | The whole thread is re-read from SQLite (500-row pages, every `parts` JSON decoded) per `assemblePrompt`, although `assemblePrompt` accepts a `messages` array that `turn.ts` never passes | `plugins/agent-loop/src/context.ts:128`, `:20-30`; `turn.ts:301,310,333` | per model call × history size |
| 3 | derivation | `instructions.resolve` walks the filesystem per model call (`readDirectory` recursive per rule dir per ancestor, `fs.exists` per marker up to `/`, `Glob.compile` per pattern per document); only file contents are cached | `plugins/agent-loop/src/context.ts:129` → `plugins/instructions/src/discovery.ts:114,92,202` | per model call |
| 4 | derivation | `tools.list` rebuilds a JSON Schema for every exposed operation, input **and** output, on every call (the `write` caller throws the output schema away) | `plugins/mcp/src/catalog.ts:77,85,94-95` (`jsonSchemaOf`), `:152` | per RPC / per MCP sync |
| 5 | derivation | The agent's tool catalog is re-derived per model call: a `tools.ids` invoke, a full `kernel.operations` scan and a `sort()` — repeated for every `tools.search` | `plugins/agent-loop/src/deferred.ts:24-40,90,139`; `plugins/mcp/src/catalog.ts:114` | per model call |
| 6 | derivation | `estimateTokens` `JSON.stringify`s the entire prompt (system + every message + every tool spec) to divide by four; `budgets` repeats the same stringify once per budget | `plugins/agent-loop/src/history.ts:284-285`; `plugins/budgets/src/engine.ts:281` | per model call, × budgets |
| 7 | derivation | `PromptPrefix.lineage` invokes `threads.tree` and then does `nodes.find` per ancestor — quadratic in the tree for a link the code itself calls immutable | `plugins/agent-loop/src/prompt-prefix.ts:56,72,78` | per model call |
| 8 | I/O | Every `@mention` of the newest message is re-resolved through `fs.read` (up to 8 files, each a full kernel invoke) per model call, for text already stored in the message | `plugins/agent-loop/src/context.ts:159` → `plugins/agent-loop/src/mentions.ts:99,52` | per model call |
| 9 | I/O | `processes.follow` polls a filesystem RPC (write + rename, then `fs.exists` every 15 ms) every 100 ms per follower, plus a log `stat`, even when the process printed nothing | `plugins/processes/src/processes.ts:59,100-116`; `control.ts:75-84` | per poll, per follower |
| 10 | I/O | `budgets.admit` reads `store.lastSeq` once per active budget inside the guard that runs before `models.invoke` | `plugins/budgets/src/engine.ts:497-501` → `:194-206` | per guarded call × budgets |
| 11 | I/O | The transport decodes each already-encoded stream element with the operation's JSON codec to recover the resume cursor the kernel computed on the typed value and threw away | `packages/transport/src/server.ts:275`; `protocol.ts:153-160`; `kernel.ts:667` | per streamed element (resumable streams) |
| 12 | I/O | The trace store re-runs retention (two `DELETE`s) on every drained span batch instead of on a clock | `plugins/observability/src/trace-store.ts:195-211` | per written batch |
| 13 | I/O | `leftovers.list` judges the owner of every item with one kernel invoke and one SQL resolve per row | `plugins/leftovers/src/plugin.ts:155-158,136-147` | per leftover item |
| 14 | I/O | Once at capacity, a topic log evicts with `Array.shift()` (O(capacity) memmove), and the MCP event ring with `splice(0, n)`, on every event | `plugins/events-bus/src/bus.ts:97`; `plugins/mcp/src/events.ts:46` | per event |
| 15 | leak | `code-intel`'s LSP client keeps the full text of every file it ever opened (`open`, plus `latest`/`raw`) in a `Map` that only a deletion event shrinks | `plugins/code-intel/src/lsp/client.ts:145-147,298,360,382` | per file diagnosed |
| 16 | leak | `keep-awake` registers one finalizer and one fiber in the generation's lifetime scope on every `hold`, and `release` removes neither | `plugins/keep-awake/src/inhibitor.ts:167-169,182` | per hold |
| 17 | leak | Per-thread semaphore maps never shrink (two plugins) | `plugins/agent-runtimes/src/plugin.ts:107-112`; `plugins/agent-loop/src/plugin.ts:131-135` | per thread ever run |
| 18 | leak | The `ended` run-id set only loses entries a later `agent.run`/`follow` reclaims, so a turn re-driven by `runs.retry` stays | `plugins/agent-loop/src/plugin.ts:144-154,205,302` | per re-driven run |
| 19 | derivation | A trigger's mention `RegExp` is compiled per message while its neighbour `pattern` is hoisted | `plugins/triggers/src/sources/kernel.ts:185,190` | per message per trigger |
| 20 | I/O | `tools.surface` stringifies every tool descriptor (full input schemas) twice per call | `plugins/mcp/src/surface.ts:42,67,105` | per RPC and per sync |

Why these wait: 1, 2 and 3 change the streaming or prompt contract and want their own measurement on a provider that
streams token by token (and 1 wants either group commit in `BusTransport` or a delta coalescer); 4–8 are the same shape
as the fixes above but need a generation-scoped cache in a plugin that does not have one yet; 9–14 are the known bus
poll problem's neighbours (adaptive backoff, batching, cursor reuse); 15–18 want a leak test like
`bench/steady-state/reload-generations.ts` per owner, not a one-line change; 19–20 are trivial but were below the
measurement line for this run.

Verified on this machine, 2026-11-28: each `before` column came from the same bench with the fix reverted, and each
test was run red before the fix and green after. Not verified: a real model-token stream (the benches drive scripted
counts), and any Linux file where `fsync` really reaches the drive.
