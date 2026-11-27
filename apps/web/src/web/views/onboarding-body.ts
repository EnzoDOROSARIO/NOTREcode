import type { Update } from 'foldkit'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { Message, type Model } from './onboarding.ts'

/** The first-run card, an Effect UI island (`views/onboarding-component.ts`): Effect UI and its host load here. */
const OnboardingIsland = islandMount('OnboardingIsland', {
  messages: [Message.Mounted],
  load: () => import('./onboarding-component.ts').then(module => ({ component: module.Onboarding, events: module.OnboardingEvents })),
  toMessage: () => Message.Mounted(),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, never, KernelClient>>(message, {
    Mounted: () => ({ model }),
  })

const view = defineView<Model, Message>((_model, h) => h.div([h.Id('onboarding-island'), h.OnMount(OnboardingIsland({}))], []))

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
