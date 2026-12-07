import { agentPresetsResolve, PresetResolution, PresetResolveFailed } from '@maocode/agent-loop/seams'
import { defineOperation } from '@maocode/kernel'
import { settingKindKey } from '@maocode/runtime-contracts/settings'
import { Schema } from 'effect'

export { agentPresetsResolve, PresetResolution, PresetResolveFailed }

/** `none` and `inherit` are reserved: they are choices (`mao presets set none|inherit`), not presets. */
export const PresetId = Schema.String.check(Schema.isPattern(/^(?!(none|inherit)$)[a-z0-9][a-z0-9-]{0,63}$/))

/**
 * What `set` takes, a plain string so `mao presets set <id>` is positional: a preset id; `inherit` to drop the thread's own
 * choice (it follows the default again); `none` for no preset at all, even under a default (on a thread; for the default
 * itself `none` and `inherit` both unset it).
 */
export const PresetChoice = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/))

/** An operation id or `prefix.*`. */
const ToolPattern = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*(\.\*)?$/))

/** A call the preset refuses, with why and the one step that allows it (`PresetCallRule` in the agent loop). */
export const CallRule = Schema.Struct({
  tool: ToolPattern,
  /** A regular expression over the call's input as JSON; empty refuses every call of the tool. */
  match: Schema.String,
  reason: Schema.NonEmptyString,
  /** What a person does to allow the call: a command or a setting, in their words. */
  grant: Schema.NonEmptyString,
})
export type CallRule = typeof CallRule.Type

/**
 * `inherit` (default): the agent's tools unchanged. Otherwise `allow` keeps only the matching tools (omitted: all),
 * `deny` removes the matching ones and `rules` refuse single calls of the tools left. Either way a preset only filters
 * the agent's tools, it never adds one.
 */
export const ToolPolicy = Schema.Union([
  Schema.Literal('inherit'),
  Schema.Struct({
    allow: Schema.optionalKey(Schema.Array(ToolPattern)),
    deny: Schema.optionalKey(Schema.Array(ToolPattern)),
    rules: Schema.optionalKey(Schema.Array(CallRule)),
  }),
])
export type ToolPolicy = typeof ToolPolicy.Type

/** `inherit` keeps the agent's approval mode; `ask` asks before every change. There is no looser value. */
export const PresetApprovals = Schema.Literals(['inherit', 'ask'])
export type PresetApprovals = typeof PresetApprovals.Type

/**
 * Where a preset's notes live. `shared` (default): every note the memory plugin holds reaches the digest as before.
 * `own`: the agent loop asks the memory digest and search for this preset's `role:<id>` notes, so a role's lessons stay
 * with that role. It is not a permission: switching between the two never needs a person.
 */
const PresetMemory = Schema.Literals(['shared', 'own'])

export const PresetBudget = Schema.Struct({
  /** Model calls per turn; the lower of this and the agent's own `maxSteps` applies. */
  maxSteps: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))),
})
export type PresetBudget = typeof PresetBudget.Type

/** A preset as data: what `.maocode/agents/<id>.json`, `<home>/agents/<id>.json` and the plugin config hold. */
export const AgentPreset = Schema.Struct({
  id: PresetId,
  name: Schema.NonEmptyString,
  description: Schema.String,
  icon: Schema.optionalKey(Schema.String).annotate({
    description: "The icon menus draw before its name, one of the page's icon names (eye, plan, terminal…); default a robot.",
  }),
  /** The role prompt, appended to the agent's system prompt after a blank line. */
  instructions: Schema.String,
  /** A model route id (`provider/model`); used when neither the caller nor the thread names one. */
  model: Schema.optionalKey(Schema.NonEmptyString.annotate({ [settingKindKey]: 'model' })),
  tools: Schema.optionalKey(ToolPolicy),
  approvals: Schema.optionalKey(PresetApprovals),
  memory: Schema.optionalKey(PresetMemory),
  budget: Schema.optionalKey(PresetBudget),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type AgentPreset = typeof AgentPreset.Type

export const PresetSource = Schema.Literals(['home', 'project', 'config', 'builtin'])
export type PresetSource = typeof PresetSource.Type

/** A preset with where it came from and the lower layers it shadows. */
export const PresetEntry = Schema.Struct({
  ...AgentPreset.fields,
  source: PresetSource,
  /** The file it was read from; `null` for config and built-in presets. */
  file: Schema.NullOr(Schema.String),
  /** Lower layers that define the same id and are hidden by this one. */
  shadows: Schema.Array(PresetSource),
})
export type PresetEntry = typeof PresetEntry.Type

/** A file the plugin saw but did not load, with why. */
const SkippedPreset = Schema.Struct({ file: Schema.String, reason: Schema.String })

export const PresetList = Schema.Struct({
  presets: Schema.Array(PresetEntry),
  skipped: Schema.Array(SkippedPreset),
  /** The installation (or project) default, `null` when unset. */
  default: Schema.NullOr(Schema.String),
})
export type PresetList = typeof PresetList.Type

export class PresetNotFound extends Schema.TaggedError<PresetNotFound>()('PresetNotFound', {
  preset: Schema.String,
  known: Schema.Array(Schema.String),
  hint: Schema.String,
}) {}

export class PresetWriteFailed extends Schema.TaggedError<PresetWriteFailed>()('PresetWriteFailed', {
  preset: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** Where `create` and `update` write: the person's home (default) or the project's `.maocode/agents/`. */
const WriteTarget = Schema.Literals(['home', 'project'])

const Errors = Schema.Union([PresetNotFound, PresetWriteFailed])

export const agentPresetsList = defineOperation({
  id: 'agentPresets.list',
  kind: 'query',
  description:
    'Every agent preset (role prompt, model, tool policy, approvals) with its source: home files, then trusted project files, then plugin config, then the built-ins. Read-only.',
  input: Schema.Struct({ tag: Schema.optionalKey(Schema.String) }),
  output: PresetList,
})

export const agentPresetsShow = defineOperation({
  id: 'agentPresets.show',
  kind: 'query',
  description: 'One agent preset as it resolves, with its source and the layers it shadows. Read-only.',
  input: Schema.Struct({ id: PresetId }),
  output: PresetEntry,
  error: PresetNotFound,
})

export const agentPresetsCreate = defineOperation({
  id: 'agentPresets.create',
  kind: 'mutation',
  description:
    'Writes a new agent preset file (home by default, or the project). Run only when the user asked. Fails when the id already exists in that place.',
  input: Schema.Struct({ preset: AgentPreset, where: Schema.optionalKey(WriteTarget) }),
  output: PresetEntry,
  error: Errors,
})

export const agentPresetsUpdate = defineOperation({
  id: 'agentPresets.update',
  kind: 'mutation',
  description:
    'Changes fields of an agent preset. A home or project preset is rewritten in place; a config or built-in one is copied to the home with the change, shadowing it. Run only when the user asked.',
  input: Schema.Struct({
    id: PresetId,
    name: Schema.optionalKey(Schema.NonEmptyString),
    description: Schema.optionalKey(Schema.String),
    instructions: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
    tools: Schema.optionalKey(ToolPolicy),
    approvals: Schema.optionalKey(PresetApprovals),
    memory: Schema.optionalKey(PresetMemory),
    budget: Schema.optionalKey(Schema.NullOr(PresetBudget)),
    tags: Schema.optionalKey(Schema.Array(Schema.String)),
    where: Schema.optionalKey(WriteTarget),
  }),
  output: PresetEntry,
  error: Errors,
})

export const agentPresetsRemove = defineOperation({
  id: 'agentPresets.remove',
  kind: 'mutation',
  description:
    'Deletes the home or project file of an agent preset; a lower layer with the same id shows again. Config and built-in presets cannot be removed. Run only when the user asked; `confirm: true` is required.',
  input: Schema.Struct({ id: PresetId, confirm: Schema.Literal(true) }),
  output: Schema.Struct({ id: PresetId, removed: Schema.String, now: Schema.NullOr(PresetSource) }),
  error: Errors,
})

export const agentPresetsSet = defineOperation({
  id: 'agentPresets.set',
  kind: 'mutation',
  description:
    "Chooses the agent preset of a thread (with threadId) or the installation default (without); `inherit` drops a thread's own choice so it follows the default; `none` runs the thread with no preset even under a default. Applies from the thread's next turn, never the running one. An agent may only switch its own thread to a preset that is not looser (same approvals, no wider tools, no higher step cap); anything else asks a person. Run only when the user asked.",
  input: Schema.Struct({ threadId: Schema.optionalKey(Schema.String), preset: PresetChoice }),
  output: Schema.Struct({
    threadId: Schema.NullOr(Schema.String),
    /** The choice as written: an id, `none` or `inherit`. */
    preset: PresetChoice,
    previous: Schema.NullOr(Schema.String),
    scope: Schema.Literals(['thread', 'installation']),
  }),
  error: Errors,
})

export const operations = [agentPresetsList, agentPresetsShow, agentPresetsCreate, agentPresetsUpdate, agentPresetsRemove, agentPresetsSet, agentPresetsResolve]
