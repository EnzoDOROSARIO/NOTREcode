import { Component, UiSchema } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { scopedId } from '../../id-scope.ts'
import { threadHoldsChannels } from '../../views/thread-holds-facts.ts'

const ThreadHolds = Component.lazy('ThreadHolds', () => import('../../views/thread-holds-component.ts').then(module => module.ThreadHolds))

export const HoldsModel = Schema.Struct({ open: Schema.Boolean })
export type HoldsModel = typeof HoldsModel.Type
export const HoldsMessage = UiSchema.TaggedEnum({ Opened: {}, Closed: {} })
export type HoldsMessage = typeof HoldsMessage.Type

const initial: HoldsModel = { open: false }
const update = (message: HoldsMessage): HoldsModel => ({ open: message._tag === 'Opened' })
const view = <M>(
  h: Html.H<M>,
  model: HoldsModel,
  inputs: { readonly threadId: string; readonly panel: string; readonly wrap: (message: HoldsMessage) => M },
) => {
  threadHoldsChannels.of(inputs.panel).publish({ scope: scopedId('').replace(/^--/u, ''), threadId: inputs.threadId, open: model.open })
  return h.div
    .key(`thread-holds:${inputs.panel}`)
    .attr('data-thread-holds-island', '')
    .children(ThreadHolds(h, { key: `thread-holds:${inputs.panel}`, props: { panel: inputs.panel }, onEmit: () => inputs.wrap(HoldsMessage.Closed()) }))
}

export class HoldsPart {
  static readonly initial = initial
  static readonly update = update
  static readonly view = view
}
