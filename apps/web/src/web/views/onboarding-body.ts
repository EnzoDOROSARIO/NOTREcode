import { Deferred, Effect, Schema, Stream } from 'effect'
import { Mount, type Update } from 'foldkit'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import { KernelClient, pageClient } from '../kernel-client.ts'
import { type Model, Message } from './onboarding.ts'

/**
 * The first-run card, an Effect UI island (`views/onboarding-component.ts`): Effect UI and its host load here, with this
 * chunk. The card draws the page's own `#onboarding` section, so the element moves into the host once both are rendered
 * (`RelocateOnboardingCard`); a write that lands bumps the shell's `Refresh`, which re-runs the same place.
 */
const RelocateOnboardingCard = Mount.defineStream('RelocateOnboardingCard', {
  args: {},
  // The page's own report answering again puts the card back where the shell drew it.
  messages: [Message.Placed, Message.Loaded],
  execute: () =>
    Stream.concat(
      Stream.fromEffect(
        Deferred.await(pageClient).pipe(
          Effect.map(() => {
            const card = globalThis.document.querySelector('#onboarding')
            const host = globalThis.document.getElementById('onboarding-island')
            if (card !== null && host !== null && card.parentElement !== host) host.append(card)
            return Message.Placed()
          }),
        ),
      ),
      Stream.never,
    ),
})

const OnboardingIsland = islandMount('OnboardingIsland', {
  args: { report: Schema.String },
  messages: [Message.Placed, Message.Refreshed, Message.Dismissed],
  load: () =>
    import('./onboarding-component.ts').then(module => ({
      component: module.Onboarding,
      events: module.OnboardingEvents,
    })),
  toMessage: event => (event._tag === 'Dismissed' ? Message.Dismissed() : Message.Refreshed()),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Loaded: ({ report }) => ({ model: { ...model, report, placed: model.placed + 1 } }),
    Failed: ({ message: error }) => ({ model: { ...model, error } }),
    Refresh: () => ({ model, commands: [] }),
    Refreshed: () => ({ model, commands: [] }),
    Placed: () => ({ model }),
    Dismissed: () => ({ model: { ...model, dismissed: true } }),
  })

const view = defineView<Model, Message>((model, h) =>
  h.div(
    [
      h.Id('onboarding-island'),
      h.Key(`onboarding:${model.placed}:${model.dismissed ? 'away' : JSON.stringify(model.report)}`),
      h.OnMount(RelocateOnboardingCard({})),
      h.OnMount(OnboardingIsland({ report: model.report })),
    ],
    [],
  ),
)

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
