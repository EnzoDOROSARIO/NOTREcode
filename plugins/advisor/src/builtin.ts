import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Schema } from 'effect'
import type { AdvisorOptions } from './plugin.ts'

/** A `provider/model` id (`models.list` names them): a settings form draws the model picker for it. */
const ModelId = Schema.String.check(Schema.isNonEmpty()).annotate({ [settingKindKey]: 'model' })

/**
 * `AutoConsultMode`, as a runtime list for the settings registry: its keys and values are the plugin's own modes, so a
 * mode added there fails `typecheck` here. The entry imports no plugin value: the boot chunk would pay for the whole
 * plugin whatever entry it enables.
 */
const autoConsultModes = Object.values({ off: 'off', 'repeated-failure': 'repeated-failure' } as const satisfies {
  readonly [Mode in NonNullable<AdvisorOptions['autoConsult']>]: Mode
})

const AdvisorConfig = Schema.Struct({
  /** The model `advisor.ask` calls when its input names none. */
  model: Schema.optionalKey(ModelId).annotate({ description: 'The model `advisor.ask` calls when its input names none.' }),
  /** Character budget of the thread excerpt the advisor reads. Default 24000. */
  maxExcerptChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 200_000 }))).annotate({
    description: 'Character budget of the thread excerpt the advisor reads. Default 24000.',
  }),
  /** Output tokens the advisor may spend on one answer. Default 2000. */
  maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_000 }))).annotate({
    description: 'Output tokens the advisor may spend on one answer. Default 2000.',
  }),
  /**
   * `repeated-failure` asks the advisor once per turn when the same tool fails twice in a row, and hands its answer to
   * the next step. Off by default: the consult spends tokens on a second model on its own.
   */
  autoConsult: Schema.optionalKey(Schema.Literals(autoConsultModes)).annotate({
    description:
      'Ask the advisor once per turn while the same tool keeps failing, and hand its answer to the next step: `repeated-failure`, or `off`. Off by default (`off`), because a consult spends tokens on a second model on its own.',
  }),
  /** How long one automatic consult may take before the step hears nothing. Default 30000. */
  consultTimeoutMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 600_000 }))).annotate({
    description:
      'How long one automatic consult may take (100–600000) before the step hears nothing. Default 30000. Only read when `autoConsult` is on. Off by default with it: the consult it bounds spends tokens.',
  }),
})
type AdvisorConfig = typeof AdvisorConfig.Type

/**
 * The `advisor` built-in entry, as data (`advisor.ask`). Off by default: every answer spends tokens on a second model, so
 * the installation opts in by enabling it with a `model`. Nothing is loaded until then, and no exposure group lists it:
 * only a caller that holds `steer` on the thread reaches it (`@tools` resolves it for UI tokens).
 */
export const advisorBuiltin = {
  id: 'advisor',
  description: 'Ask a second model for a review or an opinion on a thread: it reads a bounded excerpt and answers in text.',
  enabledByDefault: false,
  config: AdvisorConfig,
  manifest: {
    tags: ['agents'] as const,
    area: 'models' as const,
    requires: { plugins: ['threads'] },
    capabilities: { operations: ['advisor.*'] },
  },
  // Imported lazily: a boot never evaluates the plugin until the entry is enabled.
  load: async (config: AdvisorConfig) => {
    const { advisorPlugin } = await import('./plugin.ts')
    return [advisorPlugin(config)]
  },
}
