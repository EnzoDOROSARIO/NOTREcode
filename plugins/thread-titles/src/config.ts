import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Schema } from 'effect'

/** A `provider/model` id (`models.list` names them): a settings form draws the model picker for it. */
const ModelId = Schema.String.check(Schema.isNonEmpty()).annotate({ [settingKindKey]: 'model' })

/** `plugins.builtin.thread-titles.config`; every field is optional. */
export const ThreadTitlesConfig = Schema.Struct({
  /** The model a title is asked of; the cheapest available model when unset. */
  model: Schema.optionalKey(ModelId).annotate({
    description: 'The model a thread title is asked of (`provider/model`). Unset: the cheapest model this installation can call.',
  }),
  /** Output tokens one title may spend. Default 200: a title is a line, the rest is room for a model that thinks first. */
  maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 16, maximum: 4_000 }))).annotate({
    description: 'Output tokens one title may spend (16–4000). Default 200.',
  }),
})
export type ThreadTitlesConfig = typeof ThreadTitlesConfig.Type
