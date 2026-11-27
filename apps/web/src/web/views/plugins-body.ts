import type { Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { Message, OpenedInstall, type Model, type PluginsOut } from './plugins.ts'

/** Settings › Plugins' "Plugin file versions", an Effect UI island (`views/plugins-component.ts`): Effect UI loads here. */
const PluginsIsland = islandMount('PluginsIsland', {
  messages: [Message.Install],
  load: () => import('./plugins-component.ts').then(module => ({ component: module.Plugins, events: module.PluginsEvents })),
  toMessage: () => Message.Install(),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, PluginsOut, KernelClient>>(message, {
    Install: () => ({ model, outMessage: OpenedInstall.make({}) }),
  })

const view = defineView<Model, Message>((_model, h: HtmlBuilder<Message>) => h.div([h.Id('plugins-island'), h.OnMount(PluginsIsland({}))], []))

export const body: Bundle.Body<Model, Message, void, PluginsOut, KernelClient, void> = { update, view }
