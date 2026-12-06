import { ReasoningEffort } from '@maocode/models/contracts'
import { Schema } from 'effect'

/** `plugins.builtin.vision.config`; every field is optional. */
export const VisionConfig = Schema.Struct({
  model: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description: 'The model that looks at images for blind models (`provider/model`). Unset: the cheapest available model with vision.',
  }),
  maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 64, maximum: 8_000 }))).annotate({
    description: 'Output tokens one look may spend (64–8000). Default 1500.',
  }),
  reasoningEffort: Schema.optionalKey(ReasoningEffort).annotate({
    description:
      'Reasoning effort a look asks for. Default low: a description needs eyes, not thought, and DeepSeek Flash at high spent 8000 tokens thinking and answered nothing (2026-12-07).',
  }),
  cacheEntries: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000 }))).annotate({
    description: 'Answers kept in memory per server, keyed by image, question and model (0 turns the cache off). Default 256.',
  }),
})
export type VisionConfig = typeof VisionConfig.Type
