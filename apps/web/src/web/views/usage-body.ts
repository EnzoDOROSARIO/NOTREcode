import type { Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { type Inputs, Message, StartedThread, type Model, type UsageOut } from './usage.ts'

/** Settings › Usage, the page's first Effect UI island (`views/usage-component.ts`): Effect UI and its host load here. */
const UsageIsland = islandMount('UsageIsland', {
  messages: [Message.StartThread],
  load: () => import('./usage-component.ts').then(module => ({ component: module.Usage, events: module.UsageEvents })),
  toMessage: () => Message.StartThread(),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, UsageOut, KernelClient>>(message, {
    StartThread: () => ({ model, outMessage: StartedThread.make({}) }),
  })

const view = defineView<Model, Message, Inputs>((_model, _inputs, h: HtmlBuilder<Message>) => h.div([h.Id('usage-island'), h.OnMount(UsageIsland({}))], []))

export const body: Bundle.Body<Model, Message, void, UsageOut, KernelClient, Inputs> = { update, view }
