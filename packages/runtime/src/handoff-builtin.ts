import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/** A `provider/model` id (`models.list` names them): a settings form draws the model picker for it. */
const ModelId = Schema.String.check(Schema.isNonEmpty()).annotate({ [settingKindKey]: 'model' })

const HandoffConfig = Schema.Struct({
  /** Byte budget of a handoff brief. Default 16000. */
  maxBriefBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: 64_000 }))).annotate({
    description: 'Byte budget of a handoff brief. Default 16000.',
  }),
  /** A model-written summary in every summarize brief (spends tokens per handoff). Off by default; `model` is the summarizer. */
  modelSummary: Schema.optionalKey(Schema.Struct({ enabled: Schema.Boolean, model: Schema.optionalKey(ModelId) })).annotate({
    description: 'A model-written summary in every summarize brief (spends tokens per handoff). Off by default; `model` is the summarizer.',
  }),
})

/**
 * Handoffs (`threads.handoff`, `handoff.brief`, `handoff.list`). On by default: nothing runs and no model is called until
 * someone hands a thread off; the `agent.run` owner check is one indexed read per turn start without an agent.
 */
export const handoffBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'handoff',
    description: 'Hand a thread to another agent, runtime or model: continue it in place, or start a linked thread from a compact brief.',
    enabledByDefault: true,
    config: HandoffConfig,
    manifest: { tags: ['agents'], area: 'models', requires: { plugins: ['threads'] }, capabilities: { operations: ['threads.handoff', 'handoff.*'] } },
    load: async config => [(await loadPlugin('@notrecode/handoff')).handoffPlugin(config)],
  })
