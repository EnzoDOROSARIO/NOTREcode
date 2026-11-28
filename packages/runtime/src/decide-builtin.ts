import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'

const DecideConfig = Schema.Struct({
  /** The model the default judge uses; the cheapest available model when unset. */
  model: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'The model `decide.ask` judges with when its input names none.' }),
  /** Output tokens one verdict may spend. Default 1000: a verdict is a JSON line, not an essay. */
  maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_000 }))).annotate({
    description: 'Output tokens one verdict may spend. Default 1000.',
  }),
})

/**
 * The decision seam (`decide.ask`), with the default judge as a separate model turn. On by default because it costs
 * nothing until something asks: a plan step's `Judge` condition is what calls it, and a plugin can replace the judge
 * with a cheaper adapter instead.
 */
export const decideBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'decide',
    description: 'The decision seam: decide.ask returns a pass/fail verdict with a reason, judged by a separate model turn by default.',
    enabledByDefault: true,
    config: DecideConfig,
    manifest: { requires: { plugins: ['models'] }, capabilities: { operations: ['decide.*'] } },
    load: async config => [(await import('@maocode/decide')).decidePlugin(config)],
  })
