import type { Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import { css } from '../design/css.ts'
import { shellChannel } from '../effect-ui/shell-channel.ts'
import type { KernelClient } from '../kernel-client.ts'
import { type Inputs, Message, type Model, SelectedThread, StartedThread, ArchivedThread, type ThreadListOut } from './thread-list.ts'

/** The sidebar's thread list, an Effect UI island (`views/thread-list-component.ts`): Effect UI loads with this chunk. */
const ThreadListIsland = islandMount('ThreadListIsland', {
  messages: [Message.Selected, Message.StartedNew, Message.Archived],
  load: () => import('./thread-list-component.ts').then(module => ({ component: module.ThreadList, events: module.ThreadListEvents })),
  toMessage: event =>
    event._tag === 'Selected'
      ? Message.Selected({ threadId: event.threadId, title: event.title, newTab: event.newTab })
      : event._tag === 'Archived'
        ? Message.Archived({ threadId: event.threadId })
        : Message.StartedNew(),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, ThreadListOut, KernelClient>>(message, {
    Selected: ({ threadId, title, newTab }) => ({ model, outMessage: SelectedThread.make({ threadId, title, newTab }) }),
    StartedNew: () => ({ model, outMessage: StartedThread.make({}) }),
    Archived: ({ threadId }) => ({ model, outMessage: ArchivedThread.make({ threadId }) }),
  })

/**
 * The list fills the panel it is drawn in, as its Foldkit view did: its root carries `flex: 1`, so the host between it
 * and the panel has to pass the column on instead of shrinking to the rows' height.
 */
const host = css.class({ display: 'flex', flex: 1, flexDirection: 'column', minHeight: 0, minWidth: 0 })

/**
 * The host the island draws into. The shell's facts are published here, where the layout knows them, because a root's
 * props are fixed at mount (`plans/30-effect-ui.md` phase 3).
 */
const view = defineView<Model, Message, Inputs>((_model, inputs, h: HtmlBuilder<Message>) => {
  shellChannel.publish({ activeThreadId: inputs.activeId, openThreadIds: [...inputs.openIds] })
  return h.div([h.Id('thread-list-island'), h.Class(host), h.OnMount(ThreadListIsland({}))], [])
})

export const body: Bundle.Body<Model, Message, void, ThreadListOut, KernelClient, Inputs> = { update, view }
