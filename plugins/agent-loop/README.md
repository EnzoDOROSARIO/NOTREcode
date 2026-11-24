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

| Id                | Kind         | What                                                                                                                                                                                                                                                                                       |
| ----------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agent.run`       | mutation     | `{ threadId, model?, agent?, wait? }` → `{ runId, started, state }`. Starts an `agent.turn` run for the thread's pending messages (forked; `wait: true` returns once it completes or parks). A thread with an active turn returns that run (`started: false`). `matchKey` is the agent id. |
| `agent.steer`     | mutation     | `{ runId, text }`: posts the text to the turn's thread as the caller. A running turn reads it at its next model call (`next-step`); an ended one starts a new turn with the same agent and model (`new-run`).                                                                              |
| `agent.interrupt` | mutation     | `{ runId, reason? }`: `runs.cancel`, plus an in-process cut of a model call in flight. The run ends `cancelled` at its next step boundary; partial text is kept in the thread.                                                                                                             |
| `agents.list`     | query        | The configured agents, always including the default one.                                                                                                                                                                                                                                   |
| `agents.get`      | query        | One agent; `tools[].available` says which allowed operations are loaded and unary.                                                                                                                                                                                                         |
| `agent.context`   | query        | The exact prompt the next model call would send (system, messages after compaction, tools, token estimate, instruction files).                                                                                                                                                             |
| `context.compact` | mutation     | `{ threadId, agent?, model?, force?, idempotencyKey? }`: the replaceable compaction strategy (default impl at `strength: 'default'`).                                                                                                                                                      |
| `agent.events`    | subscription | Live progress of turns in this process: `StepStarted`, `TextDelta`, `ReasoningDelta`, `ToolCalled`, `ToolFinished`, `ApprovalNeeded`, `Compacted`, `StepFinished`, `TurnFinished`, filtered by `runId`/`threadId`.                                                                         |

It also contributes the `agent.turn` run kind (`runs.body` impl + `runs.kinds` entry) and an admit guard `agent-loop/humans-approve` on `runs.approve` that denies agent participants.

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

The default agent (`default`, or `defaultAgent`) exists even when `agents` does not list it; its tools are the tools-core operations (`fs.*`, `shell.*`). The allowlist grows with what a plugin loaded, without a hard dependency: `memory.note` and `memory.search` when `@maocode/memory` is registered, `workspaces.integrate` when `@maocode/workspace-jj` is, `code.diagnostics` and `code.symbols` with `@maocode/code-intel`, `processes.start`, `processes.list`, `processes.logs` and `processes.stop` with `@maocode/processes`, and `checkpoints.list` with `@maocode/checkpoints`. Starting or stopping a process is a workspace-changing command: the CLI's approval policy guards it like `shell.run`. A configured `tools` list replaces that default and is used verbatim.

### Memory in the prompt

When the kernel has `memory.digest` (`kernel.operation('memory.digest')`), every prompt ends with that thread's bounded digest after the agent prompt and the instruction files. `memory: { enabled, maxBytes }` controls it: on by default because a loaded memory plugin that never reaches the prompt stores notes nobody reads, bounded at 1200 bytes by default. A digest failure is logged and the turn continues, and `agent.context.memory` reports `{ notes, bytes, truncated }` (or `null`) so a caller can see what was added. Without the memory plugin the prompt and the tool allowlist are exactly the pre-memory ones.

## Design decisions

1. **A turn is a run body, not a separate state machine.** The run lifecycle (queued, running, waitingApproval, paused, cancelled, failed) is the runs plugin's XState machine; the body is a deterministic sequential program over journaled activities. Adding a second machine would duplicate that lifecycle.
2. **Activities per step**: `step:N:model` (build prompt, compact if needed, stream the model, post the assistant message), `step:N:tool:I` (one per tool call; `:approved` after an approval), `step:N:results` (post the tool results), `step:N:pending` (did input arrive the step did not see), `step:N:limit` and `step:N:interrupted`. On resume committed steps return their journaled result; the prompt is only rebuilt for a step that did not commit.
3. **Messages are posted once per activity key.** The key (`<runId>/step:N:…`) is the message's correlation id; a re-run step finds the message it already posted instead of posting a duplicate. Tool side effects stay at-least-once between the effect and its commit (runs' contract).
4. **Durable output is thread messages; partial output is `agent.events`.** Each step posts one assistant message (`Text`, `ToolCall`, reasoning as `Extension agent.reasoning`) and one tool-result message, both with an `Extension agent.step { runId, step, promptThrough }`. Deltas go to an in-process `agent.events` subscription instead of rewriting messages, so `messages.watch` stays append-only and cheap.
5. **The prompt is rebuilt from the thread every step**, so steering is just a message: `agent.steer` posts it, the next model call sees it. A message posted while a step ran (seq after the step's `promptThrough`) is placed after that step's output and results, so it never splits a tool call from its result. Tool calls without a result (an interrupted step) get a synthetic error result so the prompt stays valid. Messages from other participants are user input; another agent's text is prefixed with its id.
6. **Tools are operations.** The agent's allowlist of operation ids becomes tool specs: name from `toolNameOf`, description from the operation, parameters from `Schema.toJsonSchemaDocument(operation.input)`; streaming operations are never offered and a name clash fails with a hint. Calls go through `invokeEncoded` as participant `agent:<id>` with `onBehalfOf` the user who started the turn and the thread in scope, so guards, approvals, read receipts and usage attribution see the agent. Every refusal or failure (`OperationDenied`, `InvalidInput`, an operation's typed error) returns to the model as an `isError` result with the encoded error.
7. **Approvals.** `ApprovalRequired` is committed as `NeedsApproval`, then `awaitApproval(…, { onReject: 'return' })` parks the run. After `runs.approve` the call re-runs as the agent (its own participant and `onBehalfOf`) inside `withApproval({ operationId, input, by: approver })`: the grant admits the guard's `Ask` for that exact call only, keeps `Deny` winning, and the kernel's decision log records `approvedBy`, so provenance stays the agent instead of switching to the approver. After `runs.reject` the body gets `{ _tag: 'Rejected', by, reason? }` and the turn continues: the loop posts an error `ToolResult` telling the model the user rejected the call, with the reason, and the model decides what to do next. An agent's `approvalMode: 'ask'` asks before every mutation on top of the guards; a mode never loosens them. Agents cannot approve runs (admit guard).
8. **Interruption** is `runs.cancel` (cooperative) plus an in-process `Deferred` that cuts the model stream at once; the cancel applies at the following boundary. A tool call in flight is not cut.
9. **Compaction is an operation** (`context.compact`, default impl replaceable at `normal` strength). Before a model call whose estimated prompt (4 characters per token) passes `threshold × window`: prune tool results longer than `pruneMinChars` that sit before the last `keepRecentTurns` user turns; if that is not enough, summarize everything before those turns with one model call. The result is an `Extension agent.compaction { summary, throughSeq, pruned }` marker message; the prompt builder applies the latest summary and every pruned id, and stored messages never change. The cut lands only before a user turn and moves earlier until every kept message has a higher seq than every summarized one. **On by default**: it spends tokens only when the prompt would otherwise not fit, which would fail the turn.
10. **Queue.** `agent.run` on a thread with an active turn joins it. When a forked turn completes, the loop checks for messages it did not see and starts the next turn, under a per-thread lock shared with `agent.run`.
11. **Usage** is recorded by the models plugin's metering for every model call (compaction included), attributed to the thread through the invocation scope.
12. **Several runtimes behind one contract.** `agent.run`'s `matchKey` is the agent id and the native impl has `strength: 'default'`, so a Claude Code or Codex runtime contributes a `normal` impl matched on its agent ids (and a `finalize` on `agents.list`).

## Tests

`pnpm exec vitest run plugins/agent-loop` (in-process, scripted provider, the local runtime profile on a temp home extended through `ProfileOptions.builtins`):

1. `agent-loop.test.ts`: a three-step turn that reads and edits a file (instructions in the system prompt, tool specs, message provenance, streamed deltas, usage per thread, `NothingToRun` after); agents list/get and missing model/agent errors; approval guard → park → approve → continue with the agent as the call's participant (a grant, not the approver); a rejected call reaching the model as an error result while the turn continues; agents denied on `runs.approve`; steer while a tool runs (prompt order) and joining an active turn; interrupt of a model call in flight, then steer starting a new run; restart on the same home resuming without re-running the committed edit (verified to fail when tool calls are not journaled); a denied tool as an error result and `maxSteps`; `approvalMode: 'ask'`.
2. `compaction.test.ts`: summary of older turns with the recent turn verbatim, the thread unchanged; pruning large old tool results without a summary call.
3. `history.test.ts`: prompt ordering of steering messages, closing dangling tool calls, marker application, the compaction cut.
4. `agent-loop.test.ts` (memory cases): with `@maocode/memory` loaded, the digest follows the instructions in the system prompt, `agent.context.memory` counts it, the default allowlist gains `memory_note`/`memory_search`, and the byte budget truncates; with the plugin absent the prompt has no digest and the allowlist is unchanged; a disabled digest keeps the tools.

## Open

1. `agent.events` is per process and per plugin generation: a hot reload of this plugin starts a new feed, and turns resumed in another process publish there. Cross-process delivery needs the transport.
2. Token estimates are characters / 4; there is no tokenizer and no provider overflow recovery (dshfiles retries after a provider "context too long" error). Context windows are configured, not read from the model catalog (`models.list` has no window).
3. The summary request itself is not bounded: a summarized span larger than the summarizer's window fails the compaction (dshfiles chunks it).
4. `postOnce` reconciles against the 50 newest messages; a re-run step behind more than 50 newer messages would post again.
5. Instructions are resolved for the workspace root only; touched paths (for nested and `applyTo` rules) are not passed yet. The memory digest is rebuilt on every step, so a note can appear mid-turn but the prompt prefix moves; caching a frozen per-thread block (as the memory prototype did) is still open.
6. Interruption cuts model calls only in the process running the turn; a tool call in flight finishes first.
7. Follow-up turns (messages that arrived as a turn completed) start only for turns forked by `agent.run` in this process, not for turns resumed by `runs.approve` or recovery.
8. No images/attachments to the model (attachment refs become text), no per-step model or reasoning-effort choice, no parallel tool calls.
