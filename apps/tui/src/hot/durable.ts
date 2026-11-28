import { Schema } from 'effect'
import { type Model, TuiModel } from '../app/model.ts'

/**
 * What a person typed or chose, in the shape every screen version keeps. Everything else in the model is derived from
 * the kernel (threads, messages, tools, catalogs) and re-read after a swap, so a module set that cannot read the old
 * model starts from `TuiModel.initial` plus this slice instead of from nothing.
 */
const Durable = Schema.Struct({
  /** The composer draft and its caret; a text selection is transient and not carried. */
  composer: Schema.Struct({ text: Schema.String, caret: Schema.Number }),
  pastes: Schema.Array(Schema.Struct({ marker: Schema.String, text: Schema.String, expanded: Schema.Boolean })),
  /** The open thread; null is a new-thread draft. */
  selected: Schema.NullOr(Schema.String),
  focus: Schema.Literals(['sidebar', 'timeline', 'composer', 'card']),
  /** How far the timeline was scrolled, and which steps were expanded. */
  timeline: Schema.Struct({ scroll: Schema.Number, expanded: Schema.Array(Schema.String) }),
})

type DurableSlice = typeof Durable.Type

/** The durable slice of `model`, decoded: a field the schema does not name is dropped, never carried by accident. */
const durableSlice = (model: Model): DurableSlice =>
  Schema.decodeUnknownSync(Durable)({
    composer: { text: model.composer.text, caret: model.composer.caret },
    pastes: model.pastes.map(block => ({ marker: block.marker, text: block.text, expanded: block.expanded })),
    selected: model.selected,
    focus: model.focus,
    timeline: { scroll: model.timeline.scroll, expanded: model.timeline.expanded },
  })

/** The initial model a swapped module set starts from, with the durable slice of `model` carried into it. */
export const carriedModel = (model: Model): Model => {
  const slice = durableSlice(model)
  const initial = TuiModel.initial({ width: model.width, height: model.height, channel: model.channel })
  return {
    ...initial,
    composer: { ...initial.composer, text: slice.composer.text, caret: slice.composer.caret },
    pastes: slice.pastes,
    selected: slice.selected,
    focus: slice.focus,
    timeline: { ...initial.timeline, scroll: slice.timeline.scroll, expanded: slice.timeline.expanded },
  }
}
