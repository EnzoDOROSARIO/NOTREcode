import type { Update } from 'foldkit'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { islandMount } from '../effect-ui/island.ts'
import type { KernelClient } from '../kernel-client.ts'
import { Message, type Model } from './profiles.ts'

/**
 * Settings › Profile, an Effect UI island (`views/profiles-component.ts`). The rows, the badge, the switch and the way
 * back to the defaults live there; this stays the Foldkit body so `views/profiles.ts`'s `Bundle.lazy` and `main.ts` are
 * untouched. An event reports the profiles and the active one's look, which is the page's own model field for what a
 * profile asks of it — the theme and layout subscriptions read it from there.
 */
export const ProfilesIsland = islandMount('ProfilesIsland', {
  messages: [Message.Loaded],
  load: () => import('./profiles-component.ts').then(module => ({ component: module.Profiles, events: module.ProfilesEvents })),
  toMessage: event => Message.Loaded({ list: event.list, look: event.look }),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    // The island's own read, and the look the page applies. Its list rides along so the page's model says what the
    // panel shows, even though only the look is read from here on.
    Loaded: ({ list, look }) => ({ model: { ...model, list, look, busy: '', error: '' } }),
    // The rest are the messages the panel used to run itself: the island reads on mount and switches through its own
    // Commands, so the page keeps only what it acts on.
    Load: () => ({ model }),
    Use: ({ name }) => ({ model: { ...model, busy: name, notice: '', error: '' } }),
    Clear: () => ({ model: { ...model, busy: 'defaults', notice: '', error: '' } }),
    Used: ({ notice }) => ({ model: { ...model, notice } }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: '', error } }),
  })

const view = defineView<Model, Message>((_model, h) => h.div([h.Id('profiles-island'), h.OnMount(ProfilesIsland({}))], []))

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
