import { PickedRoute } from '@notrecode/models/picker-contracts'
import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Schema } from 'effect'

/** The route a title is asked of: a model, who pays for it and how long it thinks. */
const TitleModel = PickedRoute.annotate({
  [settingKindKey]: 'title-model',
  description:
    'The model that writes thread titles, the account that pays for it (null: the best usable one) and the reasoning effort (null: the provider decides).',
})

/** `plugins.builtin.thread-titles.config`; every field is optional. */
export const ThreadTitlesConfig = Schema.Struct({
  /**
   * The route a title is asked of. Unset: new threads are named automatically only when `automatic` is true; a title
   * asked for on a thread needs one.
   */
  model: Schema.optionalKey(TitleModel).annotate({
    description:
      'The model that writes thread titles, the account that pays for it and the reasoning effort. Unset: new threads are named automatically only when automatic is true; a title asked for on a thread needs one.',
  }),
  /**
   * Whether new threads are named automatically after their first answer. Unset: only when `model` is set. `true` with
   * no `model`: the cheapest model this installation can call, or the answering agent names the thread. `false`: titles
   * only when asked for.
   */
  automatic: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      'Name new threads automatically after their first answer. Unset: only when a title model is chosen. true: the cheapest available model when none is chosen, else the answering agent names the thread. false: titles only when asked for.',
  }),
  /** Output tokens one title may spend. Default 200: a title is a line, the rest is room for a model that thinks first. */
  maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 16, maximum: 4_000 }))).annotate({
    description: 'Output tokens one title may spend (16–4000). Default 200.',
  }),
})
export type ThreadTitlesConfig = typeof ThreadTitlesConfig.Type

/** Whether a new thread is titled automatically: `automatic` when set, else only when a title model is chosen. */
export const titlesAutomatically = (config: ThreadTitlesConfig): boolean => config.automatic ?? config.model !== undefined
