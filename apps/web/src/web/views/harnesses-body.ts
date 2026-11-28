import type { Update } from 'foldkit'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { Message, type Model } from './harnesses.ts'

/** Settings › Harnesses, an Effect UI island (`views/harnesses-component.ts`): Effect UI and its host load here. */
const HarnessesIsland = islandMount('HarnessesIsland', {
  messages: [Message.Mounted],
  load: () => import('./harnesses-component.ts').then(module => ({ component: module.Harnesses, events: module.HarnessesEvents })),
  toMessage: () => Message.Mounted(),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, never, KernelClient>>(message, {
    Mounted: () => ({ model }),
  })

const view = defineView<Model, Message>((_model, h) => h.div([h.Id('harnesses-island'), h.OnMount(HarnessesIsland({}))], []))

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
