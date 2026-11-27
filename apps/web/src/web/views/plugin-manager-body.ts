import type { Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { Schema } from 'effect'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { Message, type Model } from './plugin-manager.ts'

/**
 * Settings › Plugins, an Effect UI island (`views/plugin-manager-component.ts`): Effect UI and its host load here. The
 * island tells the page nothing — it reads and writes its own data, and the shell reloads plugin UI on the new
 * generation itself — so it has no events; a Mount still declares the one message the shell sends when Settings opens.
 * The Model's one flag reaches it as mount-time props: the host's `Key` follows the flag, so the request the Plugins
 * panel made mounts the island with the install form open.
 */
const PluginManagerIsland = islandMount('PluginManagerIsland', {
  args: { openInstall: Schema.optionalKey(Schema.Boolean) },
  messages: [Message.Load],
  load: () => import('./plugin-manager-component.ts').then(module => ({ component: module.PluginManager, events: Schema.Never })),
  toMessage: () => Message.Load(),
})

const update = (model: Model, message: Message) => Message.match<Update.Return<Model, Message, KernelClient>>(message, { Load: () => ({ model }) })

const view = defineView<Model, Message>((model, h: HtmlBuilder<Message>) =>
  h.div([h.Id('plugin-manager-island'), h.Key(`install:${model.installOpen}`), h.OnMount(PluginManagerIsland({ openInstall: model.installOpen }))], []),
)

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
