import type { Update } from 'foldkit'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { Message, type Model } from './profiles.ts'

/** Settings › Profile, an Effect UI island (`views/profiles-component.ts`): Effect UI and its host load here. */
const ProfilesIsland = islandMount('ProfilesIsland', {
  messages: [Message.Loaded],
  load: () => import('./profiles-component.ts').then(module => ({ component: module.Profiles, events: module.ProfilesEvents })),
  toMessage: event => Message.Loaded({ look: event.look }),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, { Loaded: ({ look }) => ({ model: { look } }), Ready: () => ({ model }) })

const view = defineView<Model, Message>((_model, h) => h.div([h.Id('profiles-island'), h.OnMount(ProfilesIsland({}))], []))

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
