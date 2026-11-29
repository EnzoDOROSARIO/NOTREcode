import { hosted } from '@maocode/docklayout'
import { Schema } from 'effect'
import type { Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { css } from '../design/css.ts'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'

/**
 * The `draft` panel's host: the layout keeps which draft the panel shows (its State persists with the layout), and the
 * panel itself is an Effect UI island (`draft-component.ts`) that lists, starts, edits and follows the draft. Picking or
 * starting one reports it here, and the host mounts the island again for that draft.
 */

const State = Schema.Struct({
  /** The draft shown; `''` lists the drafts to choose from. */
  draftId: Schema.String,
  title: Schema.String,
})
type State = typeof State.Type

const Message = defineMessageUnion({ Chose: { draftId: Schema.String, title: Schema.String } })
type Message = typeof Message.Type

const Input = Schema.Struct({ draftId: Schema.optionalKey(Schema.String), title: Schema.optionalKey(Schema.String) })
type Input = typeof Input.Type

const DraftIsland = islandMount('DraftIsland', {
  args: { draftId: Schema.String, title: Schema.String },
  messages: [Message.Chose],
  load: () => import('./draft-component.ts').then(module => ({ component: module.Draft, events: module.DraftEvents })),
  toMessage: event => Message.Chose({ draftId: event.draftId, title: event.title }),
})

const update = (_state: State, message: Message) =>
  Message.match<Update.Return<State, Message, KernelClient>>(message, { Chose: ({ draftId, title }) => ({ model: { draftId, title } }) })

/** The island fills the panel: its root is the panel's full-height column. */
const host = css.class({ boxSizing: 'border-box', height: '100%', minHeight: 0 })

/** Keyed on the draft, because an island's props are fixed at mount: a pick mounts the editor for the new draft. */
const view = defineView<State, Message, Input>((state, _input, h) =>
  h.keyed('div')(`draft:${state.draftId}`, [h.Class(host), h.OnMount(DraftIsland({ draftId: state.draftId, title: state.title }))], []),
)

export const body = hosted({
  State,
  Message,
  Input,
  init: input => ({ draftId: input.draftId ?? '', title: input.title ?? '' }),
  update: (state, message) => update(state, message),
  render: options => options.h.submodel({ slotId: options.slotId, view, model: options.state, viewInputs: options.input, toParentMessage: options.wrap }),
})
