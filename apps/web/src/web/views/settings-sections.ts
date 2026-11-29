import { Effect, Schema, Stream } from 'effect'
import { Subscription } from 'foldkit'
import { defineView } from 'foldkit/submodel'
import type { Html } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle, type AnyMessage } from 'foldkit-bundle'
import { PageUrl } from '../url-state.ts'
import { placeable } from './lazy-bundle.ts'

/**
 * Settings' sections as one vertical list (the shell's side): the built-in views, the registered Settings islands and
 * one section per plugin, each with the panel it draws. The list's grouping, filter, arrow-key focus and the phone's
 * push/Back live in `settings-sections-body.ts`, so the page pays for neither until Settings opens.
 */
export const Model = Schema.Struct({
  /** The filter box's text. */
  query: Schema.String,
  /** The section the arrows moved to (`''` follows the shown one): the roving tabindex and the Enter target. */
  focused: Schema.String,
  /** A phone pushed past the list into the shown section's panel; a wide screen always draws both. */
  pushed: Schema.Boolean,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Filtered: { value: Schema.String },
  /** The address bar moved (Back or Forward): this filter is the one it names now. */
  UrlState: { value: Schema.String },
  Focused: { index: Schema.Number, value: Schema.String },
  Opened: { value: Schema.String, push: Schema.Boolean },
  Back: {},
  /** A focus Command finished (its selector was drawn, or the row went away while it ran). */
  FocusSet: {},
})
export type Message = typeof Message.Type

/** What the shell learns: the section whose panel the user opened. */
export interface SettingsSectionsOut {
  readonly _tag: 'SelectedSection'
  readonly value: string
}

/** The shell's panel for a section, a top-level callback so it runs in the shell's boundary (Foldkit scopes those). */
export interface SettingsSectionsInputs {
  readonly selected: string
  readonly phone: boolean
  readonly draw: (value: string) => Html
}

/** The list's chunk loads the first time the shell draws Settings, never at boot. */
let loadSettingsSections: () => void = () => {}

const settingsSections = Bundle.lazy(
  {
    name: 'SettingsSections',
    Model,
    Message,
    init: () => ({ model: { query: PageUrl.read().settingsQ, focused: '', pushed: false }, commands: [] }),
    while: defineView<Model, Message, SettingsSectionsInputs>((_model, _inputs, _h) => {
      loadSettingsSections()
      return null
    }),
  },
  () => import('./settings-sections-body.ts').then(chunk => chunk.body),
)

export const SettingsSections = placeable(settingsSections)

/**
 * Loads the section list ahead of the first interaction, as the Entry a boot Subscription runs: a small chunk, so this
 * costs a request and not a budget. An interaction before it lands is a Message the bundle's `update` defers, and a
 * command that defers it draws the open dialog with an empty section panel until it replays.
 */
export const loadSettingsSectionsAtBoot = <Model, Message extends AnyMessage, R>() =>
  Subscription.make<Model, Message, R>()(_model => ({
    settingsSectionsChunk: Subscription.persistentEntry(Stream.fromEffectDrain(Effect.promise(settingsSections.load))),
  }))

loadSettingsSections = settingsSections.load
