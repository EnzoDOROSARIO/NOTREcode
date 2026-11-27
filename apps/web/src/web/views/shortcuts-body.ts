import type { Update } from 'foldkit'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { Message, type Model } from './shortcuts.ts'

/** The shortcut sheet, an Effect UI island (`views/shortcuts-component.ts`): Effect UI and its host load on first open. */
const ShortcutsIsland = islandMount('ShortcutsIsland', {
  messages: [Message.Closed],
  load: () => import('./shortcuts-component.ts').then(module => ({ component: module.Shortcuts, events: module.ShortcutsEvents })),
  toMessage: () => Message.Closed(),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, never, KernelClient>>(message, {
    Toggled: () => ({ model }),
    Opened: () => ({ model: { ...model, open: true } }),
    Closed: () => ({ model: { ...model, open: false } }),
  })

const view = defineView<Model, Message>((model, h) =>
  model.open ? h.div([h.Id('shortcuts-island'), h.OnMount(ShortcutsIsland({}))], []) : h.div([h.Id('shortcuts-island'), h.Hidden(true)], []),
)

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
