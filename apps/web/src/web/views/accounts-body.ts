import type { Update } from 'foldkit'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { Message, type Model } from './accounts.ts'

/** Settings › Accounts, an Effect UI island (`views/accounts-component.ts`): Effect UI and its host load here. */
const AccountsIsland = islandMount('AccountsIsland', {
  messages: [Message.Mounted],
  load: () => import('./accounts-component.ts').then(module => ({ component: module.Accounts, events: module.AccountsEvents })),
  toMessage: () => Message.Mounted(),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, never, KernelClient>>(message, {
    Mounted: () => ({ model }),
  })

const view = defineView<Model, Message>((_model, h) => h.div([h.Id('accounts-island'), h.OnMount(AccountsIsland({}))], []))

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
