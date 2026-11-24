# @maocode/agent-loop

The native agent loop: the first implementation of the `agent.run` contract ([plans/09-decisions.md](../../plans/09-decisions.md), "Agent runtimes"). A turn is a durable run of kind `agent.turn` (`@maocode/runs`): it builds the prompt from the thread, the workspace instructions and the agent's system prompt, streams `models.invoke`, runs the model's tool calls as kernel operations, and repeats until the model stops. Every model call and every tool call is a journaled activity, so a crash resumes without re-running committed tool calls. There was no PoC; behavior follows opencode's session prompt loop and compaction and dshfiles' `context-compaction`, reimplemented against maocode contracts.

## What it provides

| Export (`@maocode/agent-loop`)                                                                                                                           | What                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentLoopPlugin(settings?)`                                                                                                                             | The plugin (`agent-loop@0.2.0`). Setup needs nothing beyond the kernel; it uses the runs, threads, models and (optionally) tools-core, instructions, memory and workspace-jj contracts. |
| `AgentLoopSettings`, `AgentDefinition`, `CompactionSettings`, `AgentApprovalMode`                                                                        | Config Schemas, decoded at setup; a runtime built-in entry uses `AgentLoopSettings` as its config Schema.                                                                               |
| `agentRun`, `agentSteer`, `agentInterrupt`, `agentsList`, `agentsGet`, `agentContext`, `contextCompact`, `agentEvents`, `turnRunKind`                    | Operation contracts (also `@maocode/agent-loop/contracts`).                                                                                                                             |
| `AgentInfo`, `AgentContext`, `AgentEvent`, `CompactResult`, `AgentNotFound`, `AgentModelMissing`, `NothingToRun`, `AgentRunNotFound`, `AgentLoopFailure` | Schemas and errors; every error carries a `hint` with the next step.                                                                                                                    |
| `toolNameOf(operationId)`                                                                                                                                | The tool name a model sees for an operation (`fs.applyPatch` → `fs_applyPatch`).                                                                                                        |

### Operations

| Id                | Kind         | What                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agent.run`       | mutation     | `{ threadId, model?, agent?, wait? }` → `{ runId, started, state }`. Starts an `agent.turn` run for the thread's pending messages (forked; `wait: true` returns once it completes or parks). A thread with an active turn returns that run (`started: false`). `matchKey` is the agent id.                                                                               |
| `agent.steer`     | mutation     | `{ runId, text, mode? }`: posts the text to the turn's thread as the caller. `mode: 'next-step'` (default) rides the next model call; `'now'` cuts what is in flight and starts the next step with it (below). An ended turn starts a new one (`delivered: 'new-run'`). Returns `messageId` and `mode`.                                                                  |
| `agent.interrupt` | mutation     | `{ runId, reason? }`: `runs.cancel`, plus an in-process cut of a model call in flight. The run ends `cancelled` at its next step boundary; partial text is kept in the thread.                                                                                                                                                                                           |
| `agents.list`     | query        | The configured agents, always including the default one.                                                                                                                                                                                                                                                                                                                 |
| `agents.get`      | query        | One agent; `tools[].available` says which allowed operations are loaded and unary.                                                                                                                                                                                                                                                                                       |
| `agent.context`   | query        | The exact prompt the next model call would send (system, messages after compaction, tools, token estimate, instruction files).                                                                                                                                                                                                                                           |
| `agent.tools`     | query        | `{ agent?, threadId? }`: the resolved tool set: mode (`none`/`eager`/`deferred`), always-loaded and loaded tools, catalog size and token estimate.                                                                                                                                                                                                                       |
| `context.compact` | mutation     | `{ threadId, agent?, model?, force?, idempotencyKey? }`: the replaceable compaction strategy (default impl at `strength: 'default'`).                                                                                                                                                                                                                                    |
| `agent.events`    | subscription | Live progress of turns: `StepStarted`, `TextDelta`, `ReasoningDelta`, `ToolCalled`, `ToolFinished`, `ApprovalNeeded`, `Compacted`, `StepFinished`, `TurnFinished`, `SteerDelivery`, filtered by `runId`/`threadId`, plus `Lagged` for a watcher that fell behind the bus (`isAgentProgress` drops it). Turns of every process on the home with `events.backend: sqlite`. |

It also contributes the `agent.turn` run kind (`runs.body` impl + `runs.kinds` entry) and an admit guard `agent-loop/humans-approve` on `runs.approve` that denies agent participants.

### Steering: two actions, visible delivery

Two explicit actions (Happier's "steer now" / "send now", Temporal's "rides the next tool result", cmux's delivery
states; [plans/15-inspiration.md](../../plans/15-inspiration.md) HA3, TA1, CM2):

1. **`next-step`** (default). The message waits for the next safe point: a tool call in flight finishes, its result is
   posted, and the next model call's prompt holds the message after that result.
2. **`now`**. The model call in flight is cut (its partial text is kept as the step's message, its unfinished tool calls
   are dropped) and the next step starts at once with the message. A tool call in flight is cancelled when it is
   interruptible (every query, plus `steering.interruptibleTools`); a mutation in flight finishes first. Tool calls the
   step had not started are skipped. Cancelled and skipped calls get an error result telling the model why, so the
   prompt never has a call without its result. A `now` steer is not an interrupt: the run keeps going.

Each steering message reports its delivery on `agent.events` as `SteerDelivery { messageId, messageSeq, mode, state }`:
`queued` when posted, `delivered` when a model call's prompt includes it, `applied` once that call answered without being
cut. States only move forward. The registry is per thread and in process (`steering.ts`); the message itself is a durable
thread message, so a resumed turn still reads it (without the live states). A parked turn (`waitingApproval`) has nothing
in flight: either mode is delivered at the step after the approval.

The web composer sends `next-step` on Enter and `now` on ⌘/Ctrl+Enter or its lightning button; the CLI has
`mao threads steer --now`, and the REPL steers a running turn with whatever is typed (Enter) or `/now <text>`, printing
`[steer queued|delivered|applied]`. External runtimes accept `next-step` only (see `@maocode/agent-runtimes`).

## Use

```ts
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { agentLoopPlugin, AgentLoopSettings, agentRun } from '@maocode/agent-loop'

const agentLoop = builtin({
  id: 'agent-loop',
  description: 'Native agent loop.',
  enabledByDefault: true,
  config: AgentLoopSettings,
  plugins: config => [agentLoopPlugin(config)],
})
const runtime = local({ builtins: [...builtinPlugins, models, tools, instructions, agentLoop] })

// With the Kernel: post a message, then run a turn and follow it.
const { runId } = yield * kernel.invoke(agentRun, { threadId, model: 'anthropic/claude-sonnet-4-5' })
kernel.stream(agentEvents, { runId }) // deltas; completed steps are messages in the thread
```

Settings (all optional):

```ts
agentLoopPlugin({
  defaultModel: 'anthropic/claude-sonnet-4-5',
  maxSteps: 50,
  agents: [{ id: 'reviewer', model: 'deepseek/deepseek-chat', systemPrompt: 'Review only.', tools: ['fs.read', 'fs.grep'], approvalMode: 'ask' }],
  compaction: { contextWindow: 200_000, contextWindows: { 'deepseek/deepseek-chat': 64_000 }, threshold: 0.8, keepRecentTurns: 2, pruneMinChars: 2_000 },
  memory: { enabled: true, maxBytes: 1_200 },
})
```

The default agent (`default`, or `defaultAgent`) exists even when `agents` does not list it; its tools are the tools-core operations (`fs.*`, `shell.*`). The allowlist grows with what a plugin loaded, without a hard dependency: `memory.note` and `memory.search` when `@maocode/memory` is registered, `workspaces.integrate` when `@maocode/workspace-jj` is, `code.diagnostics` and `code.symbols` with `@maocode/code-intel`, `processes.start`, `processes.list`, `processes.logs` and `processes.stop` with `@maocode/processes`, `checkpoints.list` with `@maocode/checkpoints`, `code.run` with `@maocode/codemode` (its tool mode decides whether the model sees it), `agent.delegate` and `agent.children` with `@maocode/delegation` (start subagents, end the turn, be woken with their results) and `wake.me` with `@maocode/triggers` (schedule your own wake-up: a timer, a run, a PR, a script, …). Starting or stopping a process is a workspace-changing command: the CLI's approval policy guards it like `shell.run`. A configured `tools` list replaces that default and is used verbatim.

### Tool discovery (deferred tools)

Every tool schema costs prompt tokens on every model call. An agent has a small set of **always-loaded** tools (its `tools`) and an optional **catalog** (`deferredTools`: `@exposed` for what plugins mark through `tools.list`, operation ids, `prefix.*`, `!pattern` to leave some out). The default agent's catalog is `['@exposed', 'mcp.*', '!mcp.servers.*', '!tools.list']`: the exposed tools plus every MCP server's tools. An agent with its own `tools` has no catalog unless it sets one.

`deferred` decides how the catalog reaches the model:

1. `auto` (default): the catalog is sent in full while it has at most `deferThreshold.tools` tools (8) and costs at most `deferThreshold.tokens` estimated tokens (2000); above that it is deferred.
2. `always`: deferred. The model gets `tools_search` (`tools.search`: BM25 over ids and descriptions, `/regex/`, or `select:id,id`), scoped to the agent's catalog. A search loads its matches: from the next model call on, their full schemas follow the always-loaded tools. Calling a catalog tool by name also works before it is loaded. The loaded set comes from the thread's own `tools.search` results, so it survives restarts, resume and compaction.
3. `off`: the whole catalog is in every call.

`agent.tools { agent?, threadId? }` returns the resolved set: mode, always-loaded tools, loaded tools, catalog size and estimated tokens, and what the next call offers. Code mode uses the same set for an agent's program API (always-loaded plus loaded), so a program can call what a search found.

Research (2026-11-24):

1. [Anthropic tool search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool) marks tools `defer_loading`; a search result loads 3–5 matches and expands their definitions. Anthropic reports over 85% fewer definition tokens, and better selection beyond 30–50 tools.
2. [Claude Code](https://code.claude.com/docs/en/mcp) defers MCP tools by default (`ENABLE_TOOL_SEARCH`). `auto` loads tools upfront under 10% of the context window, and a tool can opt out of deferral with `alwaysLoad`.
3. dshfiles `@dshfiles/tool-search` offers two modes. `progressive` adds matches to the tool list. `cache-safe` keeps the list fixed and calls through a `tool_call` proxy. In its Codex benchmark on 335 real tools, deferral cut prompt tokens by about 95% but used about twice as many requests, lost the prompt-cache benefit and failed 3 of 12 tasks where BM25 missed the tool. On 8 tools it cost more.
4. Code mode (Cloudflare, Anthropic "code execution with MCP") lets a program call many tools in one step; it is our `code.run`.
5. opencode and Codex have no catalog-wide tool search in their reference checkouts; opencode turns Claude Code's off (`ENABLE_TOOL_SEARCH=false`).

Decision: we use Anthropic's semantics, where a search loads its matches as real tool schemas. This works with any provider and keeps the model's tool choice accurate. The `auto` threshold keeps small catalogs eager, because deferral loses there. The always-loaded prefix stays stable. Loaded tools are appended after it, so a cache miss affects only the tail. If cache misses measure worse, dshfiles' `tool_call` proxy is the fallback. Measured with the 12-tool fixture: eager sends 13 tools (3971 schema bytes, 1071 estimated prompt tokens); deferred sends 2 tools (1486 bytes, 449 tokens).

### Memory in the prompt

When the kernel has `memory.digest` (`kernel.operation('memory.digest')`), every prompt ends with that thread's bounded digest after the agent prompt and the instruction files. `memory: { enabled, maxBytes }` controls it: on by default because a loaded memory plugin that never reaches the prompt stores notes nobody reads, bounded at 1200 bytes by default. A digest failure is logged and the turn continues, and `agent.context.memory` reports `{ notes, bytes, truncated }` (or `null`) so a caller can see what was added. Without the memory plugin the prompt and the tool allowlist are exactly the pre-memory ones.

## Design decisions

1. **A turn is a run body, not a separate state machine.** The run lifecycle (queued, running, waitingApproval, paused, cancelled, failed) is the runs plugin's XState machine; the body is a deterministic sequential program over journaled activities. Adding a second machine would duplicate that lifecycle.
2. **Activities per step**: `step:N:model` (build prompt, compact if needed, stream the model, post the assistant message), `step:N:tool:I` (one per tool call; `:approved` after an approval), `step:N:results` (post the tool results), `step:N:pending` (did input arrive the step did not see), `step:N:limit` and `step:N:interrupted`. On resume committed steps return their journaled result; the prompt is only rebuilt for a step that did not commit.
3. **Messages are posted once per activity key.** The key (`<runId>/step:N:…`) is the message's correlation id; a re-run step finds the message it already posted instead of posting a duplicate. Tool side effects stay at-least-once between the effect and its commit (runs' contract).
4. **Durable output is thread messages; partial output is `agent.events`.** Each step posts one assistant message (`Text`, `ToolCall`, reasoning as `Extension agent.reasoning`) and one tool-result message, both with an `Extension agent.step { runId, step, promptThrough }`. Deltas go to the `agent.events` topic of the [`EventBus`](../events-bus/README.md) (in process by default, every process on the home with `events.backend: sqlite`; `test/cross-process.test.ts`) instead of rewriting messages, so `messages.watch` stays append-only and cheap.
5. **The prompt is rebuilt from the thread every step**, so steering is just a message. Its instruction files come from `workspace.root` asked **in the thread's scope** (the turn assembles its prompt under the run's caller, `agent.context` under whoever asks), so a thread with its own JJ workspace reads that workspace's AGENTS.md, the same tree its tools edit: `agent.steer` posts it, the next model call sees it. A message posted while a step ran (seq after the step's `promptThrough`) is placed after that step's output and results, so it never splits a tool call from its result. Tool calls without a result (an interrupted step) get a synthetic error result so the prompt stays valid. Messages from other participants are user input; another agent's text is prefixed with its id.
6. **Tools are operations.** The agent's allowlist of operation ids becomes tool specs: name from `toolNameOf`, description from the operation, parameters from `Schema.toJsonSchemaDocument(operation.input)`; streaming operations are never offered and a name clash fails with a hint. Calls go through `invokeEncoded` as participant `agent:<id>` with `onBehalfOf` the user who started the turn and the thread in scope, so guards, approvals, read receipts and usage attribution see the agent. Every refusal or failure (`OperationDenied`, `InvalidInput`, an operation's typed error) returns to the model as an `isError` result with the encoded error.
7. **Approvals.** `ApprovalRequired` is committed as `NeedsApproval`, then `awaitApproval(…, { onReject: 'return' })` parks the run. After `runs.approve` the call re-runs as the agent (its own participant and `onBehalfOf`) inside `withApproval({ operationId, input, by: approver })`: the grant admits the guard's `Ask` for that exact call only, keeps `Deny` winning, and the kernel's decision log records `approvedBy`, so provenance stays the agent instead of switching to the approver. After `runs.reject` the body gets `{ _tag: 'Rejected', by, reason? }` and the turn continues: the loop posts an error `ToolResult` telling the model the user rejected the call, with the reason, and the model decides what to do next. An agent's `approvalMode: 'ask'` asks before every mutation on top of the guards; a mode never loosens them. Agents cannot approve runs (admit guard).
8. **Review gates and approval envelopes (optional seams).** When `reviews.open` is registered (`@maocode/reviews`), a turn whose model stops with nothing pending calls it (activity `step:N:review`); a gated turn parks in `waiting` on `review:<id>`, reads the stored decision before each wait and every 5 minutes, and then completes (`accepted`), continues with the next model call (`changes-requested`: the request is a thread message) or ends with stop reason `rejected`. `agent.run` joins a turn held in review like any active turn. When `envelopes.invoke` is registered, a call that asks for approval (a guard's `Ask`, or `approvalMode: 'ask'`) is first offered to the thread's approval envelope; inside it the envelopes plugin runs the call as the agent under its own grant, outside it the call parks as before. Neither plugin is a dependency: both are called by operation id.
9. **Interruption** is `runs.cancel` (cooperative) plus an in-process `Deferred` that cuts the model stream at once; the cancel applies at the following boundary. A tool call in flight is not cut.
10. **Compaction is an operation** (`context.compact`, default impl replaceable at `normal` strength). Before a model call whose estimated prompt (4 characters per token) passes `threshold × window`: prune tool results longer than `pruneMinChars` that sit before the last `keepRecentTurns` user turns; if that is not enough, summarize everything before those turns with one model call. The result is an `Extension agent.compaction { summary, throughSeq, pruned }` marker message; the prompt builder applies the latest summary and every pruned id, and stored messages never change. The cut lands only before a user turn and moves earlier until every kept message has a higher seq than every summarized one. **On by default**: it spends tokens only when the prompt would otherwise not fit, which would fail the turn.
11. **Queue.** `agent.run` on a thread with an active turn joins it. When a forked turn completes, the loop checks for messages it did not see and starts the next turn, under a per-thread lock shared with `agent.run`.
12. **Usage** is recorded by the models plugin's metering for every model call (compaction included), attributed to the thread through the invocation scope.
13. **Several runtimes behind one contract.** `agent.run`'s `matchKey` is the agent id and the native impl has `strength: 'default'`, so a Claude Code or Codex runtime contributes a `normal` impl matched on its agent ids (and a `finalize` on `agents.list`).

## Tests

`pnpm exec vitest run plugins/agent-loop` (in-process, scripted provider, the local runtime profile on a temp home extended through `ProfileOptions.builtins`):

1. `agent-loop.test.ts`: a three-step turn that reads and edits a file (instructions in the system prompt, tool specs, message provenance, streamed deltas, usage per thread, `NothingToRun` after); agents list/get and missing model/agent errors; approval guard → park → approve → continue with the agent as the call's participant (a grant, not the approver); a rejected call reaching the model as an error result while the turn continues; agents denied on `runs.approve`; steer while a tool runs (prompt order) and joining an active turn; interrupt of a model call in flight, then steer starting a new run; restart on the same home resuming without re-running the committed edit (verified to fail when tool calls are not journaled); a denied tool as an error result and `maxSteps`; `approvalMode: 'ask'`.
2. `compaction.test.ts`: summary of older turns with the recent turn verbatim, the thread unchanged; pruning large old tool results without a summary call.
3. `tool-search.test.ts`: a scripted turn searches the deferred catalog, the match is loaded into the next call and called, and stays loaded (`agent.tools`, `agent.context`); the same 12-tool catalog eager versus deferred (13 versus 2 tools, under half the schema bytes); `auto` keeps a small catalog eager; an agent without a catalog is `none`.
4. `history.test.ts`: prompt ordering of steering messages, closing dangling tool calls, marker application, the compaction cut.
5. `steering.test.ts`: a `now` steer cuts the held model call, keeps its partial text, completes the run (not cancelled)
   and reports `queued → delivered → applied`, the next prompt ending with the message; `now` cancels an interruptible
   tool in flight and skips the step's second call (results first, then the message); `next-step` lets the tool finish
   (its real output reaches the model) and reports the same three states.
6. `agent-loop.test.ts` (memory cases): with `@maocode/memory` loaded, the digest follows the instructions in the system prompt, `agent.context.memory` counts it, the default allowlist gains `memory_note`/`memory_search`, and the byte budget truncates; with the plugin absent the prompt has no digest and the allowlist is unchanged; a disabled digest keeps the tools.

## Open

1. `agent.events` is per process and per plugin generation: a hot reload of this plugin starts a new feed, and turns resumed in another process publish there. Cross-process delivery needs the transport.
2. Token estimates are characters / 4; there is no tokenizer and no provider overflow recovery (dshfiles retries after a provider "context too long" error). Context windows are configured, not read from the model catalog (`models.list` has no window).
3. The summary request itself is not bounded: a summarized span larger than the summarizer's window fails the compaction (dshfiles chunks it).
4. `postOnce` reconciles against the 50 newest messages; a re-run step behind more than 50 newer messages would post again.
5. Instructions are resolved for the workspace root only; touched paths (for nested and `applyTo` rules) are not passed yet. The memory digest is rebuilt on every step, so a note can appear mid-turn but the prompt prefix moves; caching a frozen per-thread block (as the memory prototype did) is still open.
6. Interruption cuts model calls only in the process running the turn; a tool call in flight finishes first.
7. Follow-up turns (messages that arrived as a turn completed) start only for turns forked by `agent.run` in this process, not for turns resumed by `runs.approve` or recovery.
8. No images/attachments to the model (attachment refs become text), no per-step model or reasoning-effort choice, no parallel tool calls.
