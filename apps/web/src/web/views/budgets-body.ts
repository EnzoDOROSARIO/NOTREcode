import type { Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { Load, Message, type Model } from './budgets.ts'

/** Settings › Budgets, an Effect UI island (`views/budgets-component.ts`): Effect UI and its host load here. */
const BudgetsIsland = islandMount('BudgetsIsland', {
  messages: [Message.Changed],
  load: () => import('./budgets-component.ts').then(module => ({ component: module.Budgets, events: module.BudgetsEvents })),
  toMessage: () => Message.Changed(),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    // The island's writes, and a run's spend: the header chip reads the statuses again.
    Changed: () => ({ model, commands: [Load()] }),
    Refresh: () => ({ model, commands: [Load()] }),
    Loaded: ({ statuses }) => ({ model: { statuses } }),
    Off: () => ({ model: { statuses: [] } }),
  })

const view = defineView<Model, Message>((_model, h: HtmlBuilder<Message>) => h.div([h.Id('budgets-island'), h.OnMount(BudgetsIsland({}))], []))

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
