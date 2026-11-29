import { Effect, Schema, Stream } from 'effect'
import { Mount } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { settingsNote, settingsPanel } from '../design/common.ts'
import { placeable } from './lazy-bundle.ts'

/**
 * The user profiles (`profiles.*`, plugins/config): which one applies here and why, the others to switch to, and what
 * the active one asks of the page (a theme, a docklayout preset). Called by id with the fields it reads decoded here, so
 * the page does not carry the profile contracts (they import the runtime's config module).
 */
export const ProfileRow = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  source: Schema.String,
  active: Schema.Boolean,
  shadowed: Schema.Boolean,
})
export type ProfileRow = typeof ProfileRow.Type

export const ActiveProfile = Schema.Struct({ name: Schema.String, selectedBy: Schema.String, source: Schema.String })

export const ProfileList = Schema.Struct({ active: Schema.NullOr(ActiveProfile), chosen: Schema.Boolean, profiles: Schema.Array(ProfileRow) })
export type ProfileList = typeof ProfileList.Type

/** What the active profile asks of the page; `null` fields ask nothing. */
export const ProfileLook = Schema.Struct({ profile: Schema.NullOr(Schema.String), theme: Schema.NullOr(Schema.String), layout: Schema.NullOr(Schema.String) })
export type ProfileLook = typeof ProfileLook.Type

/**
 * The shell's side of Settings › Profile: the active profile's look, which the shell's theme and layout subscriptions
 * apply (`main.ts`). The panel is an Effect UI island that reads and switches the profiles itself
 * (`profiles-component.ts`) and reports the look after every read and switch (`profiles-body.ts`).
 */
export const Model = Schema.Struct({ look: ProfileLook })
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Loaded: { look: ProfileLook },
  /** The island's chunk loaded: a Message is what makes the lazy Bundle draw its body instead of the loading line. */
  Ready: {},
})
export type Message = typeof Message.Type

/** The island's chunk loads the first time the shell draws Settings › Profile, never at boot. */
let loadProfiles: () => Promise<void> = () => Promise.resolve()

const ProfilesChunk = Mount.defineStream('ProfilesChunk', {
  args: {},
  messages: [Message.Ready],
  execute: () => Stream.fromEffect(Effect.promise(() => loadProfiles()).pipe(Effect.as(Message.Ready()))),
})

/** The panel's shape while its chunk loads: the section and its one busy line, never a blank box. */
const profilesLoading = defineView<Model, Message>((_model, h) =>
  h.section([h.Id('profiles'), h.Class(settingsPanel), h.OnMount(ProfilesChunk({}))], [h.p([h.Class(settingsNote), h.AriaBusy(true)], ['Reading profiles…'])]),
)

const profiles = Bundle.lazy(
  {
    name: 'Profiles',
    Model,
    Message,
    init: () => ({ model: { look: { profile: null, theme: null, layout: null } }, commands: [] }),
    while: profilesLoading,
  },
  () => import('./profiles-body.ts').then(chunk => chunk.body),
)

export const Profiles = placeable(profiles)

loadProfiles = profiles.load
