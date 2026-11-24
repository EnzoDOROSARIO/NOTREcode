import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { KernelClient } from '../kernel-client.ts'
import { placeable } from './lazy-bundle.ts'

/**
 * The user profiles (`profiles.*`, plugins/config): which one applies here and why, the others to switch to, and what
 * the active one asks of the page (a theme, a docklayout preset). The page reads them at connect and after every
 * generation (switching a profile applies live). Called by id with the fields it reads decoded here, so the page does
 * not carry the profile contracts (they import the runtime's config module).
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

export const Model = Schema.Struct({
  list: Schema.NullOr(ProfileList),
  look: ProfileLook,
  /** The profile a switch is on its way to, `''` for none. */
  busy: Schema.String,
  notice: Schema.String,
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Load: {},
  Loaded: { list: ProfileList, look: ProfileLook },
  Use: { name: Schema.String },
  Clear: {},
  Used: { notice: Schema.String },
  Failed: { message: Schema.String },
})
export type Message = typeof Message.Type

const Boot = Command.define('BootProfiles', { messages: [Message.Load], execute: Effect.succeed(Message.Load()) })

/** A switch elsewhere (the CLI, an agent, another page) swaps a generation: read the profiles again. */
const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    generations: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
            Stream.drop(1),
            Stream.map(() => Message.Load()),
            Stream.catch(() => Stream.empty),
          ),
      },
    ),
  }))

/**
 * Settings › Profile and the palette's "Switch profile": the profiles, the active one with where it came from, a
 * switch per profile and a way back to the defaults. Its update and view load with the first `Load` (`profiles-body.ts`).
 */
export const Profiles = placeable(
  Bundle.lazy(
    {
      name: 'Profiles',
      Model,
      Message,
      init: () => ({
        model: { list: null, look: { profile: null, theme: null, layout: null }, busy: '', notice: '', error: '' },
        commands: [Boot()],
      }),
      subscriptions,
    },
    () => import('./profiles-body.ts').then(chunk => chunk.body),
  ),
)

export type ProfilesModel = Model
