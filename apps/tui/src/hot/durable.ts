import { Schema } from 'effect'
import { DraftHistory } from '../app/draft-history.ts'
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
  /**
   * The drafts left in other threads (`draft-history.ts`), bounded by the store the composer restores from. A history
   * walk, a reverse search and a send on its way to the kernel are not carried: only the text is the person's.
   */
  drafts: Schema.Array(
    Schema.Struct({
      thread: Schema.NullOr(Schema.String),
      draft: Schema.Struct({
        text: Schema.String,
        caret: Schema.Number,
        pastes: Schema.Array(Schema.Struct({ marker: Schema.String, text: Schema.String, expanded: Schema.Boolean })),
      }),
    }),
  ),
  /** The open thread; null is a new-thread draft. */
  selected: Schema.NullOr(Schema.String),
  focus: Schema.Literals(['sidebar', 'timeline', 'composer', 'card']),
  /** Which panes the user widened, where they were reading and which tools they unfolded. */
  panes: Schema.Struct({ intent: Schema.Literals(['auto', 'split', 'threads', 'transcript']) }),
  timeline: Schema.Struct({
    view: Schema.Struct({
      mode: Schema.Literals(['tail', 'anchored']),
      top: Schema.NullOr(Schema.Struct({ itemKey: Schema.String, sourceOffset: Schema.Number })),
    }),
    expanded: Schema.Array(Schema.String),
  }),
})

type DurableSlice = typeof Durable.Type

/** The durable slice of `model`, decoded: a field the schema does not name is dropped, never carried by accident. */
const durableSlice = (model: Model): DurableSlice =>
  Schema.decodeUnknownSync(Durable)({
    composer: { text: model.composer.text, caret: model.composer.caret },
    pastes: model.pastes.map(block => ({ marker: block.marker, text: block.text, expanded: block.expanded })),
    drafts: model.drafts.slots.slice(0, DraftHistory.limit).map(slot => ({
      thread: slot.thread,
      draft: {
        text: slot.draft.text,
        caret: slot.draft.caret,
        pastes: slot.draft.pastes.map(block => ({ marker: block.marker, text: block.text, expanded: block.expanded })),
      },
    })),
    selected: model.selected,
    focus: model.focus,
    panes: { intent: model.panes.intent },
    timeline: { view: { mode: model.timeline.view.mode, top: model.timeline.view.top }, expanded: model.timeline.expanded },
  })

/** The initial model a swapped module set starts from, with the durable slice of `model` carried into it. */
export const carriedModel = (model: Model): Model => {
  const slice = durableSlice(model)
  const initial = TuiModel.initial({ width: model.width, height: model.height, channel: model.channel, place: model.place })
  return {
    ...initial,
    composer: { ...initial.composer, text: slice.composer.text, caret: slice.composer.caret },
    pastes: slice.pastes,
    drafts: { slots: slice.drafts },
    selected: slice.selected,
    focus: slice.focus,
    panes: slice.panes,
    timeline: {
      ...initial.timeline,
      view: { mode: slice.timeline.view.mode, top: slice.timeline.view.top, bottom: null, selected: null },
      expanded: slice.timeline.expanded,
    },
  }
}
