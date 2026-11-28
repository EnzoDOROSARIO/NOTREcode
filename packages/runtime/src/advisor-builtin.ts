import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const AdvisorConfig = Schema.Struct({
  /** The model `advisor.ask` calls when its input names none. */
  model: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'The model `advisor.ask` calls when its input names none.' }),
  /** Character budget of the thread excerpt the advisor reads. Default 24000. */
  maxExcerptChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 200_000 }))).annotate({
    description: 'Character budget of the thread excerpt the advisor reads. Default 24000.',
  }),
  /** Output tokens the advisor may spend on one answer. Default 2000. */
  maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_000 }))).annotate({
    description: 'Output tokens the advisor may spend on one answer. Default 2000.',
  }),
})

/**
 * Advisors (`advisor.ask`). Off by default: every answer spends tokens on a second model, so the installation opts in by
 * enabling it with a `model`. Nothing above is loaded until then, and no exposure group lists it: only a caller that
 * holds `steer` on the thread reaches it (`@tools` resolves it for UI tokens).
 */
export const advisorBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'advisor',
    description: 'Ask a second model for a review or an opinion on a thread: it reads a bounded excerpt and answers in text.',
    enabledByDefault: false,
    config: AdvisorConfig,
    manifest: { requires: { plugins: ['threads'] }, capabilities: { operations: ['advisor.*'] } },
    load: async config => [(await loadPlugin('@maocode/advisor')).advisorPlugin(config)],
  })
