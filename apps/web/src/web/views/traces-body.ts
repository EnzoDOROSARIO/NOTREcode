import type { Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { Message, StartedThread, type Model, type TracesOut } from './traces.ts'

/** Settings › Traces, an Effect UI island (`views/traces-component.ts`): Effect UI and its host load here. */
const TracesIsland = islandMount('TracesIsland', {
  messages: [Message.StartThread],
  load: () => import('./traces-component.ts').then(module => ({ component: module.Traces, events: module.TracesEvents })),
  toMessage: () => Message.StartThread(),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, TracesOut, KernelClient>>(message, {
    StartThread: () => ({ model, outMessage: StartedThread.make({}) }),
  })

const view = defineView<Model, Message>((_model, h: HtmlBuilder<Message>) => h.div([h.Id('traces-island'), h.OnMount(TracesIsland({}))], []))

export const body: Bundle.Body<Model, Message, void, TracesOut, KernelClient, void> = { update, view }
