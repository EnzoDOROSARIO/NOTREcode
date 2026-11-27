# KV cache reuse, context injection and batched tool calls → maocode

Research + plan, 2026-11-27. Read-only: no code changed, no tests run. Sources read in a throwaway jj workspace at `main@origin` (`rzvrzxtq 3b8bb9f3`). Prior evidence: `.tmp/bench-kv-cache-2026-11-27.md` (the night's benchmark report, kept in the planning thread, not versioned) (DSH, deepseek-v4-1-flash-1017: ~24 k fixed prefix, 99 % cached warm thread, 83 % warm subagent, cache dies in ~45 min, simultaneous starts waste it).

The user's question had three parts; the investigation found maocode is **far ahead of what the request assumed** on two of them and **behind on one**:

1. Prompt caching and cache-stable layout: already built (`prompt-prefix.ts`, `cache_control`, `prompt_cache_key`, a byte-stability test). Gaps are narrow.
2. Context injection (the DSH "Context injection · subagent-settled" / "time-context" entries): **does not exist in maocode at all**. This is the largest real gap.
3. Batched parallel tool calls: **does not exist**, and it is the single biggest wall-clock cost in a multi-tool step (`turn.ts:539` is a serial loop).

## 1. What maocode does today (file:line)

**Prompt layout, stable prefix first.** The system message is built in one place, `assemblePrompt` (`plugins/agent-loop/src/context.ts:82-143`), and joined in a fixed documented order by `systemPromptOf` (`context.ts:63-64`): agent prompt → instruction files (`AGENTS.md`, thread-scoped root, `context.ts:36-46`) → bounded memory digest → mode block. Memory sits *after* the rules on purpose, and the mode block last because it is the only user-toggled part (`context.ts:58-62`). Tool specs come from `DeferredTools.resolve` (`plugins/agent-loop/src/deferred.ts:80-128`); the allowlist is the agent's tool list plus the catalog, deduplicated through `new Set` (`deferred.ts:89-92`, `tools.ts:39-49`), and `toolsetFor` builds specs in allowlist order (`tools.ts:61-66`). Nothing volatile is in the prefix.

**Nothing volatile sits early.** No time, cwd, git status, ids or todo list enters the system prompt: grep for `Clock`/`Date.now` in `plugins/agent-loop/src/` hits only `questions.ts` (answer timestamps, never prompted). cwd is *not* injected at all — instructions are resolved from `workspaceRoot` (`context.ts:43-44`) but the rendered text is the file contents only (`context.ts:122`).

**Agent prompt components are not addressable.** `ResolvedAgent.systemPrompt` is one opaque string (`context.ts:121`), so a plugin cannot contribute a typed block between rule components. That is also why maocode has no context injection: there is no seam for it.

**The prefix is frozen deliberately, with a reason.** `PromptPrefix.frozen.memory` (`plugins/agent-loop/src/prompt-prefix.ts:22-33`) memoizes the memory digest per thread + agent + compaction epoch, so a `memory.note` saved mid-turn does not move the bytes the provider cache keys on (`prompt-prefix.ts:5-11`). Invalidation is the compaction marker seq only (`context.ts:71-79`), so a mid-thread note waits for the next compaction to reach the prompt. **This is a real semantic cost the injection design in §3.1 must remove**, not just an optimization.

**Explicit breakpoints per provider.**
- Anthropic: `markCacheBreakpoints` (`plugins/models/src/anthropic.ts:22-28`) puts `cache_control` on the system message and the last message — "Anthropic caches tools, then system, so this one covers the frozen prefix" (`anthropic.ts:17-21`). Two of the four allowed, one TTL for both.
- OpenAI: `prompt_cache_key` routed per conversation (`plugins/models/src/openai.ts:26-34`).
- DeepSeek: automatic prefix caching, no key, no breakpoints.
- The request-level contract is `PromptCache { key, ttl }` with `cache: optionalKey` (`plugins/models/src/contracts.ts:76-97`), supplied by the loop (`plugins/agent-loop/src/turn.ts:288, 314`), gated by `agentLoop.promptCache` (`plugins/agent-loop/src/settings-contracts.ts:142`, resolved default **on** at `settings.ts:210`, applied at `turn.ts:280`).
- **Gap 1 (breakpoint placement):** Anthropic `cache_control` is all-or-nothing on the *last* message. There is no consecutive-turn breakpoint. Anthropic's incremental caching needs a breakpoint on the message *before the newest user turn*, otherwise each turn rewrites the whole tail. Opencode solved exactly this with a per-part `CacheHint` and an explicit 4-breakpoint budget (`~/.references/opencode/packages/ai/src/protocols/utils/cache.ts:29-35`, `bedrock-converse.ts:594-606`: "Spend the budget in tools → system → messages order to favour the highest-impact prefixes").
- **Gap 2 (openai 24 h retention):** opencode maps a TTL to `prompt_cache_retention`/`prompt_cache_options.ttl` (`utils/cache.ts:37-44`); maocode sends only the key. Minor.

**Deferred tool loading is already cache-aware in intent, unverified in behavior.** `deferred.ts:114-117` appends every catalog tool a `tools.search` found *to the end* of the offered specs, derived from stored messages — appending is the right shape for an append-only prefix. But each append still invalidates everything after the tool block, and nothing tests the resulting stability.

**Compaction and pruning keep the prefix.** `compactThread` (`plugins/agent-loop/src/compaction.ts:47-142`) prunes large tool results by writing a **marker message** (`compaction.ts:92-109`); "stored messages never change" (`compaction.ts:42-46`). The prompt applies the marker on read: `Conversation.of` collects `pruned`/`summary` (`history.ts:123-157`) and `toModelMessages` renders placeholders (`history.ts:167-211`). So the history is append-only by construction and a compaction costs exactly one cache miss — which is the correct design. **Gap 3:** nothing prevents a future editor from pruning *inside* the live cached window (`keepRecentTurns` tail, `compaction.ts:83`) and silently invalidating the prefix; there is no invariant test.

**Byte-stability is partially tested.** `plugins/agent-loop/test/agent-modes.test.ts:156-211` asserts `request.system + tools` is identical across the 3 steps of a turn while a note is saved, and that `cache.key` is stable; with `promptCache.enabled: false` it asserts the prefix *moves*. Strong. **Gap 4:** it covers one turn with no compaction and no injection, asserts on `system + tools` only (not `messages`), and does not cover "two consecutive turns".

**Telemetry exists.** `usageOf` normalizes `cachedTokens` (cache read) and derives `inputTokens` including cache writes (`plugins/models/src/provider.ts:153-169`); `costMicros` prices cached vs uncached (`provider.ts:172-177`); `input.cacheWrite` reaches `provider.ts:160` but is **dropped from `TokenUsage`** (`provider.ts:163-168` has no field for it). `agent.context` reports `cache: { calls, inputTokens, cachedTokens, hitPercent }` (`plugins/agent-loop/src/context-contracts.ts:54`, `context-report.ts:36-37`). The observability usage store persists `cached_tokens` and cost (`plugins/observability/src/usage-store-sql.ts:51-68`). **Gap 5:** no per-turn `cacheWrite` count and no `cacheMissReason` (which of: new turn, compaction, injection, toolset change, TTL expiry) — so a regression is visible as a number but not attributable.

**Tool calls run strictly sequentially.** `turn.ts:539` is `for (const call of answer.toolCalls.entries())` with an explicit lint suppression: *"tool calls run in the order the model gave them, each journaled"* (`turn.ts:538`). Each call is journaled and can park on approval (`turn.ts:372-421`). Journaling and event publishing are per index (`step:${step}:tool:${index}`, `turn.ts:374, 543`), so ordered results are already a hard invariant of the record. `tools-core` already knows how to bound its own fan-out (`plugins/tools-core/src/fs-tools.ts:342` `concurrency: 16`, `shell.ts:172` unbounded), so the missing piece is one level up. Ten read calls, today, cost the sum of their latencies.

## 2. How the others do it

| Question | Reference | What they do (path:line) |
|---|---|---|
| Injection framing | dshfiles | `RuntimeContextProjection.project` (`~/dev/dshfiles/plugins/@dshfiles/agent-loop/src/native/runtime-context.ts:164-180`) emits **one user message** `<system-reminder>…</system-reminder>` from named `ContextSnapshotSection` contributions, appended to history — never editing the prefix. When nothing changed since the last retained snapshot it emits **nothing** (`:167`), which is the load-bearing cache rule. A reset says so explicitly instead of rewriting earlier text (`:21`, `:168-171`). |
| Keeping the prefix across a system-prompt change | dshfiles | `SystemPromptProjection.project` (`runtime-context.ts:99-114`): on a capable continuing series it **appends** the changed system text after the cached history; it moves the text to node 0 (a prefix rewrite) only on an incapable route, a clear, or a new series. `:69-72`: emitting nothing when the latest node already holds the rendering, "moving the same text to node 0 would change the request prefix without changing the prompt". |
| Injection kinds | dshfiles | `subagent-settled` is a **turn trigger** with a source kind (`plugins/@dshfiles/chat/src/native/chat/turn-trigger.ts:61`), alongside `agent-message`, `team-message`, `webhook`, `schedule`, `tool-jobs`. `runtime-context`, `skill-catalog`, `compact-checkpoint` are the injected-message kinds (`tooling/dshx/packages/dshx/src/platform/session-digest.ts:89`). A watcher must not mistake an injection for a user turn (`plugins/@dshfiles/goal-stall-guard/src/host.ts:96`). |
| Breakpoint budget | opencode | `Cache.take` spends a shared 4-breakpoint budget per request and counts dropped ones, warned once (`~/.references/opencode/packages/ai/src/protocols/utils/cache.ts:5-35`); order tools → system → messages (`bedrock-converse.ts:594-606`). Bedrock uses positional `cachePoint` blocks right after the cached content (`utils/bedrock-cache.ts:5-13`), with model-specific TTL fallback (`:47-54`). |
| Parallel tools | opencode | Each provider `tool-call` is forked the moment it streams, **before** the model finishes: `Effect.forkScoped` + `uninterruptibleMask` (`packages/core/src/session/runner/step.ts:138-160`), then `Fiber.awaitAll` after the stream ends (`:176-185`). Concurrency is *unbounded* and adaptive. Ordered results are not a global queue: "each publishing fiber is sequential, so per-source order holds by construction, and consumers fold by id/ordinal rather than global position" (`runner/publish-llm-event.ts:95-107`). |
| Concurrency cap | codex / maocode precedent | codex's `codex-rs` checkout here holds only `tui` (422 `.rs` files, no `core`), so `supports_parallel_tool_calls` could not be verified — **not claimed**. Unverified for codex. |
| Not applicable | t3code | ACP client that drives external agent CLIs (`~/.references/t3code/packages/effect-acp`, `packages/provider-fx`); it does not own the tool loop, so it contributes nothing to batching or prefix layout. Reject as a source here. |

### Adopt / adapt / reject log

Per `.agents/skills/adopt-from-reference` §4. In a report-only request the log lives here, not in `plans/15`.

| Item | Source | Verdict | Why | Lands at | Proof |
|---|---|---|---|---|---|
| Typed injection contributions appended as one reminder message, emitted only on change | dshfiles `runtime-context.ts:164-180` | **adapt** | The concept is exactly what maocode lacks; port it as a kernel operation + contribution, not a DSH Host file | Chunk A | test: no change → no message; change → one appended message; prefix hash unchanged |
| Keep the system prefix by appending changed system text | dshfiles `runtime-context.ts:99-114` | **reject** | maocode has one system string, no in-history system nodes per route; adopting it would duplicate the prompt-assembly owner. The injected-reminder path covers the same need with one mechanism | — | — |
| One shared 4-breakpoint budget, tools → system → messages, warn on drop | opencode `utils/cache.ts:5-35` | **adapt** | maocode marks 2 of 4 unconditionally; a budget + ordering turns that into a policy instead of a constant | Chunk B | test: a long conversation spends ≤ 4, warns once, marks the *right* four |
| Consecutive-turn breakpoint (message before the last user turn) | opencode `bedrock-converse.ts:594-606` + Anthropic semantics | **adapt** | Anthropic rewrites the tail without it; this is where incremental caching is actually gained | Chunk B | test: turn 2's first breakpoint index equals turn 1's last-message index |
| `prompt_cache_retention` / `prompt_cache_options.ttl` | opencode `utils/cache.ts:37-44` | **adapt (deferred)** | DeepSeek/OpenAI automatic caches already give 45+ min; the measured expiry was ~45 min on DeepSeek, so a 24 h retention is a real win but not first. Reopen when a route reports misses on long-idle threads | Chunk B (optional) | bench: warm-after-60-min hit rate |
| Per-tool-call fiber, results folded by ordinal | opencode `runner/step.ts:138-185` | **adapt** | maocode's journal + ordered `ToolResult` parts already dictate fold-by-index; what is missing is the fan-out. **Reject unbounded**: maocode's journal, approval parking and steering are per call, so bound at 8 and serialize mutations | Chunk D | test: 10 calls, 3 mutations → concurrency ≤ 8, mutation order == model order, result order == call order |
| `<system-reminder>` tag framing verbatim | dshfiles / Claude Code | **adapt** | Keep the tag (models are trained on it) but escape `</system-reminder>` inside content, as dshfiles does (`runtime-context.ts:172`) | Chunk A | test: a note containing the closing tag cannot break framing |
| Cache hint per prompt part | opencode `schema` `CacheHint` | **reject** | maocode already has `PromptCache` at request level; a per-part hint is a second way to say the same thing (parallel concept) until a provider needs per-part TTLs | — | — |
| `subagent-settled` as an injection *kind* | dshfiles `turn-trigger.ts:61` | **adapt** | maocode's delegation plugin knows when a child settles; it should contribute an injection instead of only a thread message | Chunk A (kind list) + later | test: a settled child produces exactly one injection |

## 3. Design

### 3.1 Cache-stable prompt layout and typed context injections

**Layout (unchanged, and now enforced):** `[tools] [system: agent → instructions → memory → mode] [history …] [injected reminders]`. Stable-prefix rule: **the first N messages never change once sent.** New facts arrive as *appended* reminders.

**New seam:** a first-class injected-context operation, `agent.context.inject`, with a Schema contract:

```ts
// plugins/agent-loop/src/context-injection-contracts.ts (new)
ContextInjection = Schema.Struct({
  kind: Schema.Literals(['time', 'child-settled', 'file-changed', 'notification', 'skill-loaded']),
  /** Stable per kind+subject: a second injection with the same key replaces the first in the pending queue. */
  key: Schema.String,
  text: Schema.String,
  /** Contribution id, for `agent.context` and the audit trail. */
  source: Schema.String,
})
```

- Contributors (a new `agent-context` contribution phase) supply the *current value* of each kind — the time plugin the clock, delegation the children that settled, files the changed paths, notifications the unread ones.
- The loop reads those contributions **once per model step, between steps, after the model call** (`turn.ts:358`, before the next `assemblePrompt`), diffs them against the last-sent snapshot, and appends **one** `<system-reminder>` message per changed kind-set — or **nothing** when nothing changed. This is dshfiles' rule (`runtime-context.ts:167`) and the whole point: an unchanged kind must not cost a byte.
- Injections are **stored thread messages** (append-only, `postOnce`-style, `as` = a service participant like `agent-loop/stop-check`, `turn.ts:462`), so they survive restart, replay and compaction exactly like any other message. They render after history, so they can never touch the cached prefix.
- The injected message participates in `hasPending`'s "not the agent itself" test (`turn.ts:169-174`) — they must **not** be counted as pending user input, or every injection reopens the turn. Add an author kind to exclude, the mistake `goal-stall-guard` had to guard against (`host.ts:96`).
- **This removes the frozen-memory cost:** a mid-thread `memory.note` no longer waits for a compaction — its contribution changes, the diff emits one reminder, and the prefix bytes stay still. `PromptPrefix.frozen` stays as the *prefix* guard (it is correct); the *content* arrives via injection.

**Breakpoints per provider (Gap 1).** Replace `anthropic.ts:22-28`'s fixed pair with a budget-driven placement: (1) system end, (2) **the message before the newest user turn** (the consecutive-turn breakpoint), (3) tools end when the toolset changed, (4) the last message. Warn once when the budget drops one (opencode shape). Keep one TTL (the longer-before-shorter rule at `anthropic.ts:17-21` still holds).

### 3.2 Parallel tool execution, bounded, ordered

Replace the serial loop at `turn.ts:539` with a scheduler that keeps the two existing invariants — ordered results and per-index journaling — and adds concurrency class:

```ts
// plugins/agent-loop/src/tool-scheduler.ts (new)
const classOf = (operation: AnyOperation | undefined) =>
  operation === undefined ? 'serial'
  : operation.kind === 'query' ? 'parallel'
  : operation.parallelSafe === true ? 'parallel'   // new opt-in on the operation contract (packages/kernel/src/operation.ts)
  : 'serial'
```

- **Read-only (`kind === 'query'`) parallel by default**, bounded at `agentLoop.toolConcurrency` (default 8, Effect `Effect.forEach(..., { concurrency })`).
- **Mutations serialized** unless the operation declares `parallelSafe: true` (opt-in, no default), so ordering guarantees writes keep are explicit.
- **Results keep model order** regardless of completion order: fan out, collect into an indexed array, then push `ToolResult`s in index order exactly as today (`turn.ts:542`). A parked approval (`NeedsApproval`, `turn.ts:384-420`) yields through the serial path, because the user's answer is a global decision.
- A `now` steer (`turn.ts:362-370`) is already per-call; the scheduler must not start a call whose steer arrived, and must cancel in-flight interruptible calls on a later steer. Emit `ToolFinished` per call as it completes (events are per index already, `turn.ts:543`).
- Journal: `step:${step}:tool:${index}` keys must stay, so replay (index `:481`) sees the same record. Concurrent activity must be replay-visible in index order.

### 3.3 Pruning and compaction that keep the cached prefix

Already append-only (`compaction.ts:92-109`). Add the missing invariant rather than a mechanism:
- Prune only results whose seq is **at or below the last compaction marker**, never inside the live window; assert it instead of trusting `keepRecentTurns` (`compaction.ts:83-85`).
- An injection is a stored message, so it is prunable/compaction-visible like any other; the new total (message) is invalidated by the marker, as today.

### 3.4 Per-turn cache telemetry

- Add `cacheWrite` to `TokenUsage` and carry it through `usageOf` (`provider.ts:157-169`, which already reads `input.cacheWrite` at `:160` but discards it).
- Add `cacheMissReason` to the per-step record: `new-turn | compaction | injection | toolset | ttl | unknown`, decided by comparing the prefix hash and the previous request (`PromptPrefix.hash`, `prompt-prefix.ts:49-57`).
- Surface: `agent.context.cache` ({calls, inputTokens, cachedTokens, cacheWrite, hitPercent, lastMissReason}) and `mao usage` / `mao traces list`, which already persist cost and `cached_tokens`.

### 3.5 Benchmark and the failing-on-regression test

- Bench: a 10-call step with 10 real file reads, before/after, wall time and summed tool latency (`bench/`); plus a warm-thread cold-start cache hit rate.
- Test (the ask): extend `agent-modes.test.ts:156-211` to (1) two consecutive turns, (2) one compaction, (3) one injection, and assert `system + tools + the first K messages` is byte-identical across every step. It must fail if anyone moves a volatile value into the prefix.

## 4. Chunks and owners (disjoint files; land B and D in parallel, A before C)

| Chunk | Executor | Files |
|---|---|---|
| A typed context injections | Opus | new `plugins/agent-loop/src/context-injection*.ts`, `plugins/agent-loop/src/context.ts` (assembly only), `plugins/agent-loop/src/contracts.ts` (author kind), `plugins/agent-loop/src/turn.ts` (§3.2's replacement aside, injection point only), new `plugins/agent-loop/test/context-injection.test.ts` |
| B breakpoint budget + cache telemetry | Flash | `plugins/models/src/anthropic.ts`, `plugins/models/src/contracts.ts`, `plugins/models/src/provider.ts`, `plugins/models/src/openai.ts`, `plugins/agent-loop/src/context-report.ts`, `plugins/agent-loop/src/context-contracts.ts`, `plugins/models/test/anthropic-cache.test.ts` |
| C byte-stability test (the 4th ask) | Flash | `plugins/agent-loop/test/agent-modes.test.ts` (new cases), new `plugins/agent-loop/test/prefix-stability.test.ts` |
| D parallel tool scheduler | Opus | new `plugins/agent-loop/src/tool-scheduler.ts`, `plugins/agent-loop/src/turn.ts` (L537-544 only), `plugins/agent-loop/src/settings.ts`, `plugins/agent-loop/src/settings-contracts.ts`, new `plugins/agent-loop/test/tool-scheduler.test.ts` |
| E compaction prune boundary | Flash | `plugins/agent-loop/src/compaction.ts`, `plugins/agent-loop/src/history.ts`, `plugins/agent-loop/test/compaction.test.ts` |
| F bench | any | new `bench/kv-cache-2026-11-27/measure.ts` |

`turn.ts` is shared by A and D: A touches the injection read-out between steps, D replaces L537-544. Sequence A then D, or let D own the whole `turn.ts` edit and A hand it the call site.

Do NOT touch: `plugins/agent-loop/src/prompt-prefix.ts` (the frozen prefix is correct), `plugins/agent-loop/test/agent-modes.test.ts` L156-211 (C extends it, nobody else), `plans/*`, `VISION.md`, `plugins/threads/**`, `plugins/delegation/**` (A only defines the contribution kind; a later chunk wires the source).

## 5. Traps

1. An injection that is counted as pending input reopens every turn (`turn.ts:169-174`); exclude the injection author kind explicitly.
2. Unbounded tool concurrency breaks approval parking and steering ordering; 8 is the default, and a mutation is serial unless it opts in.
3. `Effect.forEach` over tool calls must not lose the per-index journal key, or replay (`turn.ts:481`) diverges from the live turn.
4. Anthropic's 4 breakpoints are a *budget across tools, system and messages*; exceeding it is an API error, not a warning.
5. A breakpoint on the last message that is a tool result is wasted (Anthropic only caches up to the breakpoint, and tool results churn); mark the message before the newest user turn.
6. `prompt_cache_key` must stay the thread id (`turn.ts:288`); a per-step key destroys reuse, and the test already pins it (`agent-modes.test.ts:204`).
7. Bedrock/openai TTL minimums: pass `ttl` only where the route accepts it, or drop it (opencode `bedrock-cache.ts:51-53`).
8. Two sessions started simultaneously both miss — the finding in the bench report. Nothing in code can fix that; state it in the docs instead of hiding it.

## 6. Done (each executor, own workspace)

1. `pnpm exec vitest run plugins/agent-loop/test plugins/models/test` → pass; the prefix-stability test fails on `main` for the injection case (it does not exist) and passes after A.
2. `node --run typecheck`, `pnpm exec oxlint <files>` (0 errors, no new cap), `node --run lint:cycles`.
3. Report before/after for the 10-call step (wall, summed tool latency) and the warm-thread `hitPercent`.
4. Lead: re-check §3.5's test really fails when a timestamp is moved into the system prompt; if it cannot fail, the test proves nothing.
