import { BusLagged } from '@maocode/events-bus'
import { defineOperation } from '@maocode/kernel'
import { ModelId, ModelMessage, ToolSpec } from '@maocode/models/contracts'
import { RunState } from '@maocode/runs/contracts'
import { ThreadArchived, ThreadNotFound, ThreadsStorageFailure } from '@maocode/threads/contracts'
import { Schema } from 'effect'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const PositiveCount = Schema.Int.check(Schema.isGreaterThan(0))

/** The run kind every native turn runs as (`runs.start { kind: 'agent.turn' }`). */
export const turnRunKind = 'agent.turn'

/**
 * `inherit`: the installation's approval guards decide (tools-core `approvals`). `ask`: on top of them, the loop asks
 * before every mutation the agent calls. A mode can only tighten the guards, never loosen them.
 */
export const AgentApprovalMode = Schema.Literals(['inherit', 'ask'])
export type AgentApprovalMode = typeof AgentApprovalMode.Type

/**
 * How the agent's tool catalog reaches the model. `auto`: in full while it is small (`deferThreshold`), else deferred.
 * `always`: deferred: the model gets `tools_search`, and the full schemas of what a search found from the next step on.
 * `off`: every catalog tool is in every model call.
 */
export const DeferredMode = Schema.Literals(['auto', 'always', 'off'])
export type DeferredMode = typeof DeferredMode.Type

export const DeferThreshold = Schema.Struct({
  /** `auto` defers once the catalog has more tools than this. Default 8. */
  tools: Schema.optionalKey(Count),
  /** `auto` defers once the catalog's schemas would cost more estimated tokens than this. Default 2000. */
  tokens: Schema.optionalKey(Count),
})
export type DeferThreshold = typeof DeferThreshold.Type

/** A named agent as configured. Omitted fields take the plugin defaults. */
export const AgentDefinition = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/)),
  description: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(ModelId),
  systemPrompt: Schema.optionalKey(Schema.String),
  /** Operation ids the agent may call as tools. Streaming operations are never offered. */
  tools: Schema.optionalKey(Schema.Array(Schema.String)),
  approvalMode: Schema.optionalKey(AgentApprovalMode),
  maxSteps: Schema.optionalKey(PositiveCount),
  /**
   * The catalog beyond `tools`: `@exposed` (what plugins mark, `tools.list`), operation ids, `prefix.*`, and `!pattern`
   * to leave some out. Default for an agent without `tools`: `['@exposed', 'mcp.*', '!mcp.servers.*', '!tools.list']`
   * (the exposed tools and every MCP server's tools); for an agent with `tools`: none.
   */
  deferredTools: Schema.optionalKey(Schema.Array(Schema.String)),
  deferred: Schema.optionalKey(DeferredMode),
  deferThreshold: Schema.optionalKey(DeferThreshold),
})
export type AgentDefinition = typeof AgentDefinition.Type

export const CompactionSettings = Schema.Struct({
  /** Compact automatically before a model call whose prompt passes the threshold. On by default: without it a long thread fails once it outgrows the window. */
  enabled: Schema.optionalKey(Schema.Boolean),
  /** Context window in tokens for models not listed in `contextWindows`. */
  contextWindow: Schema.optionalKey(PositiveCount),
  contextWindows: Schema.optionalKey(Schema.Record(Schema.String, PositiveCount)),
  /** Fraction of the window the estimated prompt may fill before compaction runs. */
  threshold: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0.05, maximum: 1 }))),
  /** User turns kept verbatim at the end of the prompt. */
  keepRecentTurns: Schema.optionalKey(PositiveCount),
  /** Older tool results longer than this (JSON characters) are pruned before anything is summarized. */
  pruneMinChars: Schema.optionalKey(PositiveCount),
  /** Model that writes summaries; defaults to the turn's model. */
  model: Schema.optionalKey(ModelId),
})
export type CompactionSettings = typeof CompactionSettings.Type

/**
 * The memory digest included in every system prompt. On when the memory plugin is loaded: it is bounded, and without it
 * the agent cannot see notes that a future thread would otherwise have to rediscover.
 */
export const MemorySettings = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  /** Byte budget for the digest block. */
  maxBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 128, maximum: 8_000 }))),
})
export type MemorySettings = typeof MemorySettings.Type

/** How `agent.steer { mode: 'now' }` treats a tool call in flight. */
export const SteeringSettings = Schema.Struct({
  /**
   * Operations a `now` steer may cancel while they run, besides every query (reads are always safe to cut). A mutation
   * not listed here finishes first; tool calls the step had not started yet are skipped either way.
   */
  interruptibleTools: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type SteeringSettings = typeof SteeringSettings.Type

/** Plugin configuration (`plugins.builtin.agent-loop.config` once the runtime lists it). */
export const AgentLoopSettings = Schema.Struct({
  steering: Schema.optionalKey(SteeringSettings),
  agents: Schema.optionalKey(Schema.Array(AgentDefinition)),
  /** The agent `agent.run` uses without `agent`. Defaults to `default`, which exists even when `agents` does not list it. */
  defaultAgent: Schema.optionalKey(Schema.String),
  /** Model for agents that name none. */
  defaultModel: Schema.optionalKey(ModelId),
  /** Model calls per run before the loop stops; agents may set their own. */
  maxSteps: Schema.optionalKey(PositiveCount),
  /** How the tool catalog reaches the model for agents that set no `deferred` of their own. Default `auto`. */
  deferred: Schema.optionalKey(DeferredMode),
  compaction: Schema.optionalKey(CompactionSettings),
  memory: Schema.optionalKey(MemorySettings),
})
export type AgentLoopSettings = typeof AgentLoopSettings.Type

export const AgentTool = Schema.Struct({
  operationId: Schema.String,
  /** The name the model sees: the operation id with every character outside `[A-Za-z0-9_-]` replaced by `_`. */
  toolName: Schema.String,
  /** False when no loaded plugin defines the operation, or it streams. */
  available: Schema.Boolean,
})

export const AgentInfo = Schema.Struct({
  id: Schema.String,
  description: Schema.String,
  model: Schema.NullOr(Schema.String),
  systemPrompt: Schema.String,
  tools: Schema.Array(AgentTool),
  approvalMode: AgentApprovalMode,
  maxSteps: PositiveCount,
  isDefault: Schema.Boolean,
})
export type AgentInfo = typeof AgentInfo.Type

export class AgentNotFound extends Schema.TaggedError<AgentNotFound>()('AgentNotFound', {
  agent: Schema.String,
  known: Schema.Array(Schema.String),
  hint: Schema.String,
}) {}

export class AgentModelMissing extends Schema.TaggedError<AgentModelMissing>()('AgentModelMissing', { agent: Schema.String, hint: Schema.String }) {}

export class NothingToRun extends Schema.TaggedError<NothingToRun>()('NothingToRun', { thread: Schema.String, hint: Schema.String }) {}

export class AgentRunNotFound extends Schema.TaggedError<AgentRunNotFound>()('AgentRunNotFound', { runId: Schema.String, hint: Schema.String }) {}

/** A dependency (runs, threads, models) failed; `message` names it and `hint` says what to do. */
export class AgentLoopFailure extends Schema.TaggedError<AgentLoopFailure>()('AgentLoopFailure', { message: Schema.String, hint: Schema.String }) {}

const ThreadErrors = [ThreadNotFound, ThreadArchived, ThreadsStorageFailure] as const

export const agentRun = defineOperation({
  id: 'agent.run',
  kind: 'mutation',
  description:
    "Runs the native agent loop on a thread's pending messages as a durable `agent.turn` run and returns its run id; follow it with agent.events or runs.watch. A thread that already has an active turn returns that run (new messages join it at its next model call). `wait: true` returns once the run completes or parks. Spends model tokens: runs only when the user asked.",
  input: Schema.Struct({
    threadId: Schema.String,
    model: Schema.optionalKey(ModelId),
    agent: Schema.optionalKey(Schema.String),
    wait: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({ runId: Schema.String, started: Schema.Boolean, state: RunState }),
  error: Schema.Union([AgentNotFound, AgentModelMissing, NothingToRun, AgentLoopFailure, ...ThreadErrors]),
  // External runtimes (Claude Code, Codex) contribute impls matched on their agent ids; the native loop serves the rest.
  matchKey: input => input.agent ?? 'default',
})

/**
 * `next-step` (default): the message waits for the turn's next safe point and rides its next model call, after any tool
 * result in flight. `now`: the model call in flight is cut (its partial text kept), a running interruptible tool is
 * cancelled, tool calls not started yet are skipped, and the next step starts at once with the message.
 */
export const SteerMode = Schema.Literals(['next-step', 'now'])
export type SteerMode = typeof SteerMode.Type

/** Where a steering message is: posted and waiting (`queued`), in a model call's prompt (`delivered`), answered (`applied`). */
export const SteerState = Schema.Literals(['queued', 'delivered', 'applied'])
export type SteerState = typeof SteerState.Type

export class SteerUnsupported extends Schema.TaggedError<SteerUnsupported>()('SteerUnsupported', {
  runId: Schema.String,
  mode: SteerMode,
  hint: Schema.String,
}) {}

export const agentSteer = defineOperation({
  id: 'agent.steer',
  kind: 'mutation',
  description:
    'Posts a user message to the thread of a turn. `mode: "next-step"` (default) lets a running turn read it at its next model call; `mode: "now"` interrupts the model call (and an interruptible tool) in flight and starts the next step with it. If the turn already ended, a new turn starts with the same agent and model (`delivered: "new-run"`). Its delivery (queued, delivered, applied) is reported on agent.events. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String, text: Schema.NonEmptyString, mode: Schema.optionalKey(SteerMode) }),
  output: Schema.Struct({
    runId: Schema.String,
    messageSeq: Count,
    /** The posted message; `SteerDelivery` events on agent.events name it. */
    messageId: Schema.optionalKey(Schema.String),
    mode: Schema.optionalKey(SteerMode),
    delivered: Schema.Literals(['next-step', 'new-run']),
  }),
  error: Schema.Union([AgentRunNotFound, AgentNotFound, AgentModelMissing, NothingToRun, AgentLoopFailure, SteerUnsupported, ...ThreadErrors]),
})

export const agentInterrupt = defineOperation({
  id: 'agent.interrupt',
  kind: 'mutation',
  description:
    'Stops a turn: a model call in flight in this process is cut at once, a running tool finishes first, and the run ends `cancelled` at its next step boundary. Parked turns cancel at once. Runs only when the user asked; agent.run starts a new turn.',
  input: Schema.Struct({ runId: Schema.String, reason: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({ runId: Schema.String, state: RunState }),
  error: Schema.Union([AgentRunNotFound, AgentLoopFailure]),
})

export const agentsList = defineOperation({
  id: 'agents.list',
  kind: 'query',
  description: 'The configured agents (always including the default one) with their model, system prompt, tools and approval mode.',
  input: Schema.Struct({}),
  output: Schema.Array(AgentInfo),
})

export const agentsGet = defineOperation({
  id: 'agents.get',
  kind: 'query',
  description: 'One configured agent; `tools[].available` says which allowed operations are loaded.',
  input: Schema.Struct({ id: Schema.String }),
  output: AgentInfo,
  error: AgentNotFound,
})

export const AgentContext = Schema.Struct({
  agent: Schema.String,
  model: Schema.String,
  system: Schema.String,
  messages: Schema.Array(ModelMessage),
  tools: Schema.Array(ToolSpec),
  estimatedTokens: Count,
  /** Highest message seq the prompt includes. */
  through: Count,
  /** Instruction files that were included, in order. */
  instructions: Schema.Array(Schema.String),
  /** The bounded memory digest appended after the instructions, or null when the memory plugin is not loaded. */
  memory: Schema.NullOr(Schema.Struct({ notes: Count, bytes: Count, truncated: Schema.Boolean })),
})
export type AgentContext = typeof AgentContext.Type

export const agentContext = defineOperation({
  id: 'agent.context',
  kind: 'query',
  description:
    "The exact prompt the agent's next model call on a thread would send: system prompt with instructions, messages after compaction, tools, and the token estimate.",
  input: Schema.Struct({ threadId: Schema.String, agent: Schema.optionalKey(Schema.String), model: Schema.optionalKey(ModelId) }),
  output: AgentContext,
  error: Schema.Union([AgentNotFound, AgentModelMissing, AgentLoopFailure, ...ThreadErrors]),
})

export const CompactResult = Schema.Struct({
  compacted: Schema.Boolean,
  /** Tool-call ids whose results are now replaced by a placeholder in the prompt. */
  pruned: Schema.Array(Schema.String),
  /** Seq of the last message the summary replaces, null when nothing was summarized. */
  summarizedThrough: Schema.NullOr(Count),
  tokensBefore: Count,
  tokensAfter: Count,
  /** Seq of the compaction marker message, null when nothing changed. */
  markerSeq: Schema.NullOr(Count),
})
export type CompactResult = typeof CompactResult.Type

export const contextCompact = defineOperation({
  id: 'context.compact',
  kind: 'mutation',
  description:
    "Shrinks a thread's agent prompt: prunes large old tool results first, then summarizes older turns through a model call, keeping recent turns verbatim. Writes a compaction marker message; the stored messages are never changed. Without `force` it does nothing below the threshold. Spends model tokens: runs only when the user asked or a turn needs it.",
  input: Schema.Struct({
    threadId: Schema.String,
    agent: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(ModelId),
    force: Schema.optionalKey(Schema.Boolean),
    /** Makes a retried compaction return the marker an earlier attempt wrote instead of writing a second one. */
    idempotencyKey: Schema.optionalKey(Schema.String),
  }),
  output: CompactResult,
  error: Schema.Union([AgentNotFound, AgentModelMissing, AgentLoopFailure, ...ThreadErrors]),
})

const EventBase = { runId: Schema.String, threadId: Schema.String, step: Count }

/** Live progress of turns in this process. Durable state is in the thread and the run journal; these are the partial updates. */
export const AgentEvent = Schema.Union([
  Schema.TaggedStruct('StepStarted', EventBase),
  Schema.TaggedStruct('TextDelta', { ...EventBase, delta: Schema.String }),
  Schema.TaggedStruct('ReasoningDelta', { ...EventBase, delta: Schema.String }),
  Schema.TaggedStruct('ToolCalled', { ...EventBase, callId: Schema.String, operationId: Schema.String, input: Schema.Json }),
  Schema.TaggedStruct('ToolFinished', { ...EventBase, callId: Schema.String, isError: Schema.Boolean }),
  Schema.TaggedStruct('ApprovalNeeded', { ...EventBase, callId: Schema.String, reason: Schema.String }),
  Schema.TaggedStruct('Compacted', { ...EventBase, pruned: Count, summarizedThrough: Schema.NullOr(Count) }),
  Schema.TaggedStruct('StepFinished', { ...EventBase, finishReason: Schema.String, messageSeq: Schema.NullOr(Count) }),
  Schema.TaggedStruct('TurnFinished', { ...EventBase, stopReason: Schema.Literals(['stop', 'max-steps', 'interrupted', 'rejected']) }),
  /** A steering message moved: `queued` when posted, `delivered` when a model call's prompt includes it, `applied` once that call answered. */
  Schema.TaggedStruct('SteerDelivery', { ...EventBase, messageId: Schema.String, messageSeq: Count, mode: SteerMode, state: SteerState }),
])
export type AgentEvent = typeof AgentEvent.Type

/**
 * What `agent.events` sends: an `AgentEvent`, or `Lagged` when this watcher fell further behind than the bus retains.
 * The partial updates in the lagged range are gone; the completed steps are in the thread (`messages.watch`).
 */
export const AgentEventsOutput = Schema.Union([AgentEvent, BusLagged])
export type AgentEventsOutput = typeof AgentEventsOutput.Type

/** For watchers that only render progress: keeps the `AgentEvent`s, drops `Lagged` (the thread has the completed steps). */
export const isAgentProgress = (output: AgentEventsOutput): output is AgentEvent => output._tag !== 'Lagged'

export const agentEvents = defineOperation({
  id: 'agent.events',
  kind: 'subscription',
  description:
    'Live progress of agent turns (text and reasoning deltas, tool calls, approvals, compaction), filtered by run or thread: turns of this process, and of every process on the same home when the event bus backend is `sqlite`. A `Lagged` event says partial updates were dropped for a slow watcher. Completed steps are messages in the thread; read them with messages.watch.',
  input: Schema.Struct({ runId: Schema.optionalKey(Schema.String), threadId: Schema.optionalKey(Schema.String) }),
  output: AgentEventsOutput,
})

const ToolRef = Schema.Struct({ operationId: Schema.String, toolName: Schema.String })

export const AgentToolset = Schema.Struct({
  agent: Schema.String,
  /** `none`: no catalog; `eager`: the catalog is in every call; `deferred`: found through `tools_search`. */
  mode: Schema.Literals(['none', 'eager', 'deferred']),
  /** Tools in every model call: the agent's `tools` (plus `tools_search` when deferred, plus the catalog when eager). */
  alwaysLoaded: Schema.Array(ToolRef),
  /** Catalog tools a search in this thread found, offered in full from then on (deferred mode, with `threadId`). */
  loaded: Schema.Array(ToolRef),
  catalog: Schema.Struct({ size: Count, estimatedTokens: Count }),
  /** What the next model call offers: tool count and estimated schema tokens. */
  offered: Schema.Struct({ tools: Count, estimatedTokens: Count }),
})
export type AgentToolset = typeof AgentToolset.Type

export const agentTools = defineOperation({
  id: 'agent.tools',
  kind: 'query',
  description:
    "An agent's resolved tool set: the always-loaded tools, the deferred catalog's size and token cost, and with `threadId` the catalog tools a search in that thread loaded.",
  input: Schema.Struct({ agent: Schema.optionalKey(Schema.String), threadId: Schema.optionalKey(Schema.String) }),
  output: AgentToolset,
  error: Schema.Union([AgentNotFound, AgentLoopFailure, ...ThreadErrors]),
})

export const operations = [agentRun, agentSteer, agentInterrupt, agentsList, agentsGet, agentContext, agentTools, contextCompact, agentEvents] as const
