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
 * island reads and writes its own data; its one event says its install form closed, which clears the shell's request
 * (the Model's flag) so a later mount does not open it again. A Mount still declares the message the shell sends when
 * Settings opens, and the Model's flag reaches the island as mount-time props: the host's `Key` follows the flag, so the
 * request the Plugins panel made mounts the island with the install form open.
 */
const PluginManagerIsland = islandMount('PluginManagerIsland', {
  args: { openInstall: Schema.optionalKey(Schema.Boolean) },
  messages: [Message.Load, Message.InstallClosed],
  load: () => import('./plugin-manager-component.ts').then(module => ({ component: module.PluginManager, events: module.PluginManagerEvents })),
  toMessage: () => Message.InstallClosed(),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Load: () => ({ model }),
    // The install form closed: the request the Plugins panel made is spent, so the next mount does not reopen it.
    InstallClosed: () => ({ model: { installOpen: false } }),
  })

const view = defineView<Model, Message>((model, h: HtmlBuilder<Message>) =>
  h.div([h.Id('plugin-manager-island'), h.Key(`install:${model.installOpen}`), h.OnMount(PluginManagerIsland({ openInstall: model.installOpen }))], []),
)

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
