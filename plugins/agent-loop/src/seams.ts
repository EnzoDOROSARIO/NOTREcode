import { defineOperation } from '@notrecode/kernel/operation'
import { Context, Effect, Schema } from 'effect'

/**
 * Seams other plugins (external hooks, policies) use to talk back to the model during a turn. Kept free of the loop's
 * own imports so a plugin can depend on them without loading the agent loop.
 */

/** One note for the model about the tool call that just ran: a hook's block reason or its additional context. */
export interface ToolFeedbackNote {
  readonly source: string
  readonly kind: 'block' | 'context'
  readonly text: string
}

export interface ToolFeedbackShape {
  /** Adds a note to the tool result the model reads; outside an agent tool call it is dropped. */
  readonly add: (note: ToolFeedbackNote) => Effect.Effect<void>
}

/**
 * Provided by the agent loop around each tool call it runs. A `finalize` on the tool's operation (which runs in the same
 * fiber) adds notes; the loop puts them in the tool result. The default, outside a tool call, drops them.
 */
export const ToolFeedback = Context.Reference<ToolFeedbackShape>('notrecode/agent-loop/ToolFeedback', {
  defaultValue: () => ({ add: () => Effect.void }),
})

/**
 * A call a preset refuses while the tool stays offered: `tool` is an operation id or `prefix.*`, `match` a regular
 * expression over the call's input as JSON (empty: every call). The refusal the model reads names `reason` and `grant`,
 * the step a person takes to allow it.
 */
const PresetCallRule = Schema.Struct({
  tool: Schema.String,
  match: Schema.String,
  reason: Schema.String,
  grant: Schema.String,
})

/**
 * Which tools a preset leaves the agent: `allow` (`null`: every tool the agent has) narrowed by `deny`. Patterns are
 * operation ids or `prefix.*`. A policy only filters what the agent already has; it never adds a tool. `rules` refuse
 * single calls of a tool the agent keeps (absent: none).
 */
export const PresetToolPolicy = Schema.Struct({
  allow: Schema.NullOr(Schema.Array(Schema.String)),
  deny: Schema.Array(Schema.String),
  rules: Schema.optionalKey(Schema.Array(PresetCallRule)),
})
export type PresetToolPolicy = typeof PresetToolPolicy.Type

/**
 * What the agent loop takes from a thread's preset, resolved at turn start: the role prompt appended to the agent's
 * system prompt, the model when nobody named one, the tool policy, and limits that may only tighten the agent's own
 * (`approvals: 'ask'` asks before every change; `maxSteps` caps the agent's).
 */
export const PresetOverlay = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  instructions: Schema.String,
  model: Schema.NullOr(Schema.String),
  tools: PresetToolPolicy,
  approvals: Schema.Literals(['inherit', 'ask']),
  /** `shared` (default) keeps every note; `own` scopes the memory digest and search to this preset's `role:<id>` notes. */
  memory: Schema.Literals(['shared', 'own']),
  maxSteps: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
})
export type PresetOverlay = typeof PresetOverlay.Type

export const PresetResolution = Schema.Struct({
  threadId: Schema.NullOr(Schema.String),
  /** `null`: no preset applies and the thread runs exactly as without the presets plugin. */
  preset: Schema.NullOr(PresetOverlay),
  /**
   * `thread`: the thread's own preset; `agent`: the one the thread's agent names (the thread chose none); `default`: the
   * installation's (or project's) default; `opted-out`: the thread chose no preset, even though a default may exist;
   * `none`: nothing is chosen anywhere.
   */
  selectedBy: Schema.Literals(['thread', 'agent', 'default', 'opted-out', 'none']),
  /** Where the preset was read from: `home`, `project`, `config` or `builtin`. */
  source: Schema.NullOr(Schema.String),
})
export type PresetResolution = typeof PresetResolution.Type

export class PresetResolveFailed extends Schema.TaggedError<PresetResolveFailed>()('PresetResolveFailed', {
  preset: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * The preset a thread's next turn runs with. Defined here, implemented by a presets plugin (`@notrecode/agent-presets`):
 * the loop asks it at `agent.run` when an implementation is loaded, and a thread bound to a preset that no longer
 * resolves fails the turn instead of silently running without the preset's limits.
 */
export const agentPresetsResolve = defineOperation({
  id: 'agentPresets.resolve',
  kind: 'query',
  exposure: ['ui'],
  description:
    "The agent preset a thread's next turn runs with (its own, else the installation default), as the agent loop applies it: role prompt, model, tool policy, approvals and step cap. Read-only.",
  input: Schema.Struct({
    threadId: Schema.optionalKey(Schema.String),
    /** The preset the thread's agent names: it wins over the default, never over the thread's own choice. */
    agentPreset: Schema.optionalKey(
      Schema.String.annotate({ description: 'The preset the thread’s agent names; it wins over the default, never over the thread’s own choice.' }),
    ),
  }),
  output: PresetResolution,
  error: PresetResolveFailed,
})

const StopCheckInput = Schema.Struct({
  runId: Schema.String,
  threadId: Schema.String,
  agent: Schema.String,
  step: Schema.Int,
  /** True when an earlier check in this turn already kept it going (Claude Code's `stop_hook_active`): avoid loops. */
  stopHookActive: Schema.Boolean,
})
type StopCheckInput = typeof StopCheckInput.Type

export const StopCheckOutput = Schema.Struct({
  /** Keep the turn going: `reason` is posted to the thread and the model answers it. */
  continue: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
})
export type StopCheckOutput = typeof StopCheckOutput.Type

/**
 * Asked when an agent turn is about to stop. The agent loop answers `{ continue: false }`; a plugin `finalize` may answer
 * `{ continue: true, reason }` to keep the turn going, at most `maxStopContinues` times per turn. Changes nothing itself.
 */
export const agentStopCheck = defineOperation({
  id: 'agent.stopCheck',
  kind: 'query',
  description:
    'Asked when an agent turn is about to stop; a plugin may answer continue: true with a reason to keep the turn going (bounded per turn). Changes nothing.',
  input: StopCheckInput,
  output: StopCheckOutput,
})
