import type { Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { Schema } from 'effect'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { Message, type Model } from './config.ts'

/**
 * Settings › General, an Effect UI island (`views/config-component.ts`): Effect UI and its host load here. The island
 * tells the page nothing — it reads and writes its own data — so it has no events; a Mount still declares the one
 * message the shell sends when Settings opens.
 */
const ConfigIsland = islandMount('ConfigIsland', {
  messages: [Message.Load],
  load: () => import('./config-component.ts').then(module => ({ component: module.Config, events: Schema.Never })),
  toMessage: () => Message.Load(),
})

const update = (model: Model, message: Message) => Message.match<Update.Return<Model, Message, KernelClient>>(message, { Load: () => ({ model }) })

const view = defineView<Model, Message>((_model, h: HtmlBuilder<Message>) => h.div([h.Id('config-island'), h.OnMount(ConfigIsland({}))], []))

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
