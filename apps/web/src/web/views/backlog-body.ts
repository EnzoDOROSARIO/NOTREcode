import type { Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { PageUrl } from '../url-state.ts'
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
    // Opening is a place worth coming back to; closing refines it, so Back does not reopen a board the user shut.
    Opened: () => {
      PageUrl.write({ board: '1' }, 'push')
      return { model: { ...model, open: true } }
    },
    Closed: () => {
      PageUrl.write({ board: null }, 'replace')
      return { model: { ...model, open: false } }
    },
  })

/**
 * Open: the island mounts, and it draws nothing until its own first read answers (`#backlog-island-empty` carries a
 * `hidden` of its own, so the page stays uncovered meanwhile). Closed: the host is a fresh, empty, hidden element — the
 * two branches carry a `Key` of their own, so closing unmounts the island instead of keeping its DOM under a `hidden`.
 */
const view = defineView<Model, Message>((model, h: HtmlBuilder<Message>) =>
  model.open
    ? h.div([h.Id('backlog-island'), h.Key('backlog:open'), h.OnMount(BacklogIsland({}))], [])
    : h.div([h.Id('backlog-island'), h.Key('backlog:closed'), h.Hidden(true)], []),
)

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
