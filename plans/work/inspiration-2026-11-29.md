> Status (2026-11-29): **Candidates, not approved.** Five chunks cut from the watchtower dogfood scan of the same day ([plans/15](../../plans/15-inspiration.md#dogfood-scan-2026-11-29-what-the-watched-repos-shipped)); each is one executor slot, failing-first, and none is a decision until the owner takes it. What the run itself got wrong is in §6 and is not part of these five.

# Plan: inspiration-2026-11-29 — five items worth one slot each

Base `main@origin` 95ca4808. Read AGENTS.md + PRINCIPLES.md first. `node --run <script>` (arguments after `--`), never `pnpm run`. Default test timeout 2 s; no fixed sleeps, no mocks.

## 1. Ranking

Ordered by value closed per unit of change, not by the size of the upstream feature. Each row is one chunk; a chunk's own proof is its failing-first test.

| #   | Chunk                                                          | Idea                             | Why this rank                                                                                                                       | Reaches                                                                                         |
| --- | -------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 1   | Unknown input fields are refused and the closest one is named  | KD5 (Kody)                       | Every channel decodes through one function, so one check fixes a silent-wrong-answer class everywhere: CLI `--json`, MCP, HTTP, peers. | `packages/kernel/src/boundary.ts`, `packages/kernel/src/hints.ts`, `packages/kernel/test/`       |
| 2   | "Send now" is withdrawn once the turn is stopping               | T39 (t3code)                     | A race a person hits on every interrupt: the action outlives the state it needs. Small surface, exact test.                          | `plugins/agent-loop/src/contracts.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/tui/src/`   |
| 3   | One render per batch of transcript deltas                      | HP6 (Happier)                    | The web re-renders per token on a fast provider; batching is one timer and one state update, and the measurement is a render count. | `apps/web/src/web/views/thread-view.ts`, `apps/web/test/`                                        |
| 4   | MCP tools must declare what they do to the world                | PD7 (Paradev)                    | The declaration already exists in part; the gap is `openWorldHint` and refusing silence. Cheap, and it is writing-plugins rule 2.   | `plugins/mcp/src/server.ts`, `plugins/mcp/src/client.ts`, `plugins/mcp/test/`                    |
| 5   | A budget can be scoped to one compute worker                    | MI4 (Mischief)                   | Only worth it once fleet runs spend real money; the scope list and the engine are one file each, so it lands small or not at all.    | `plugins/budgets/src/contracts.ts`, `plugins/budgets/src/engine.ts`, `plugins/budgets/test/`      |

## 2. Chunk 1 — refuse unknown input fields, name the closest one

**Seam.** `packages/kernel/src/boundary.ts:8` decodes an operation's input with `Schema.decodeUnknownEffect(Codecs.json(operation.input))`, and Effect Schema drops keys the schema does not declare. `mao op run watchtower.scan '{"sourcesx":["t3code"]}'` today reports a full scan of every source: the typo is not an error, it is silently nothing.

**Change.** After a successful decode, compare the raw input's own keys with the operation's declared top-level fields (only when the declared schema is a struct, never for a record or passthrough input) and fail with `InvalidInput` naming each unknown field and the closest known one; compare names with separators and case removed, so `packageId` suggests `package_id`. `errorHints` gets the sentence that says where the field list is (`mao ops describe <id>`).

**Failing-first check.** `packages/kernel/test/boundary.test.ts`: invoke an operation whose input is `Schema.Struct({ sources: Schema.Array(Schema.String) })` with `{ sourcesx: ['a'] }`; it succeeds today, and the test expects `InvalidInput` whose message names `sourcesx` and suggests `sources`. A second case pins that a declared `Schema.Record` input still accepts any key.

## 3. Chunk 2 — withdraw "Send now" while the turn is stopping

**Seam.** `agent.steer { mode: 'now' }` (`plugins/agent-loop/src/contracts.ts`) interrupts the model call in flight; `agent.interrupt` is what asks for the stop. Between the ask and the teardown, the web queue control and the TUI binding still offer the now-steer.

**Change.** Read the stop-requested fact from the run detail the view already holds (the `runs.get` row the view renders), and when it is set: drop the now-steer item from the queue control, and refuse `agent.steer { mode: 'now' }` on that run with a reason naming the stop and pointing at `runs.get`. The refusal is the operation's, not the binding's, so every channel agrees.

**Failing-first check.** An agent-loop test: start a turn, ask for the interrupt, then `Effect.flip(kernel.invoke(agentSteer, { …, mode: 'now' }))` and assert the refusal names the stop. Today the steer is accepted and lands on a turn being torn down. A web island test then asserts the queue control lists no now-steer for that run.

## 4. Chunk 3 — one render per batch of transcript deltas

**Seam.** `apps/web/src/web/views/thread-view.ts:415` folds each `TextDelta` into the model on arrival, so a provider streaming 400 deltas causes 400 state updates and renders.

**Change.** A small batcher the model owns: deltas accumulate for `batchMillis` (default 100) and flush once, on the timer or at the next structural event (`ToolCalled`, `ToolFinished`, `TurnFinished`), whichever comes first. The stream, the event shape and the transcript rows are unchanged; only the fold's granularity is.

**Failing-first check.** A unit test on the fold with `TestClock`: 50 deltas inside one window produce one model update whose text is the concatenation, and a `ToolCalled` in the middle flushes what came before. Today each delta is its own update (the test counts 50).

## 5. Chunk 4 — an MCP tool must say what it does to the world

**Seam.** `plugins/mcp/src/server.ts:360-364` publishes `title`, `readOnlyHint` and `destructiveHint` from the operation's declared kind (`read-only`/`mutation`); `openWorldHint` has no source and a tool that declares nothing is published silently. `plugins/mcp/src/client.ts:99` already reads `readOnlyHint` back for sandboxed calls.

**Change.** Derive `openWorldHint` from a declared operation facet (an operation that reaches the network, a provider or a remote machine), and refuse to add a tool whose declaration cannot answer read-only and destructive — with a hint naming the operation and the field to add. Third-party MCP tools keep their own annotations; this is about the tools we publish.

**Failing-first check.** `plugins/mcp/test/server.test.ts`: an operation registered with no declared kind is not listed, and the refusal names `mao ops describe <id>`. Today it is listed with `readOnlyHint: false, destructiveHint: false`, which claims a safe mutation that may not be one.

## 6. Chunk 5 — a budget can be scoped to one compute worker

**Seam.** `budgetScopes` (`plugins/budgets/src/contracts.ts:15`) is `installation | project | thread | agent | participant | trigger | run`; `plugins/budgets/src/engine.ts:560-600` resolves each scope to a subject. A fleet run on a paid box has no scope of its own: its calls land in the project's bucket, so capping one worker caps its siblings.

**Change.** One more scope, `worker`, subject = the compute worker the run executes on (the fleet row already names it), rejected when the run has no worker. The existing thresholds, pause-at-boundary and grants apply unchanged.

**Failing-first check.** `plugins/budgets/test/budgets.test.ts`: two workers in one project, a `costMicros` budget scoped to worker A; spend from B passes and spend from A refuses at the threshold. Today the budget can only be scoped to the project, so B's spend refuses A's calls (the test records that).

## 7. Findings from the dogfood run (not part of the five)

The run that produced these items also produced friction. Two were bugs and are fixed in the same change, each with a failing-first test:

1. **The storage failure dropped the driver's reason.** A full `/tmp` (the tmpfs was 100 % when the first scan ran) surfaced as `the watchtower database could not be read or written: Failed to execute statement`, with a hint to check the file is writable and not locked — the wrong cause, and a dead end. `plugins/watchtower/src/store.ts` now appends the SQLite cause (`database or disk is full`, `no such table: …`) and the hint says `mao doctor`. Test: `plugins/watchtower/test/watchtower.test.ts`.
2. **An interrupted clone bricked a source.** A clone killed by `commandTimeoutMs` leaves `<home>/watchtower/sources/<id>` without `.git`; the next scan ran `git clone` into that non-empty directory, which git refuses, and the warning pointed at the URL and network — the source would never be read again (the run left exactly this state for `orca`, and recovered only because `.git` happened to survive). `plugins/watchtower/src/read-source.ts` now clears a cache directory that has no `.git` before cloning. Test: `plugins/watchtower/test/scan.system.test.ts`.

Left as findings, not fixed here:

3. **`cmux` cannot be scanned at the default timeout.** Its clone takes 135 s and 1.2 GB against `commandTimeoutMs` 60 000, so every scan pays the full timeout and the source stays empty (also verified by hand: `git clone --filter=blob:none` of `manaflow-ai/cmux` in 2 m 14 s). Cheapest fix is a per-source timeout or a docs-only row; either changes the catalog, so it needs a decision.
4. **"Recent notable changes" disappears on a second scan.** The report reads the latest snapshot's commits, which are "since the previous scan"; a second scan has none, so a fresh home that scanned twice reports `0 notable` for every project even though the first scan had 50 commits each. The report should read since the last *report* (what `watchtower.diff` already computes), or keep the last non-empty commits per source.
5. **Global flags must follow the group.** `mao --verbose watchtower sources` answers `Unexpected positional argument: "sources"`; `mao watchtower sources --verbose` works. Golden rule 11 asks for the obvious form to work.
6. **An untrusted project warns on every command's stdout-adjacent stderr**, including `watchtower sources --json`: `project triggers in <cwd>/.maocode are not loaded: the project is not trusted`. Harmless for `jq` (the warning is on stderr), noisy in a scripted run.
7. **The `dsh` source's default `localPath` is a machine-specific pnpm store path** (README open item 4). On any other machine the source is a warning, and the catalog's DSH column comes from the curated baseline alone.
