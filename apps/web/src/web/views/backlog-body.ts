import type { Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { type Model, Message } from './backlog.ts'

/**
 * The board, an Effect UI island (`views/backlog-component.ts`): Effect UI and its host load here. The island reads and
 * writes its own backlog; its one event says the person closed it, which closes the shell's placement, and a Mount still
 * declares the message the shell sends when the launcher opens the board.
 */
const BacklogIsland = islandMount('BacklogIsland', {
  messages: [Message.Opened, Message.Closed],
  load: () => import('./backlog-component.ts').then(module => ({ component: module.Backlog, events: module.BacklogEvents })),
  toMessage: () => Message.Closed(),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Opened: () => ({ model }),
    Closed: () => ({ model }),
  })

/**
 * The board covers the page, so its host waits for the board's first read: the island draws nothing until then, and the
 * host's `hidden` keeps that empty drawing out of the layout (`display: none`, the UA rule, before any style).
 */
const view = defineView<Model, Message>((_model, h: HtmlBuilder<Message>) => h.div([h.Id('backlog-island'), h.Hidden(true), h.OnMount(BacklogIsland({}))], []))

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
