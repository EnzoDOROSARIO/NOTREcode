import { Command, Component } from '@effect/ui'
import { Effect, Schema } from 'effect'
import { deviceStore } from '@notrecode/web-plugin/device-store'

/**
 * The panel kinds' titles and icons as this device last saw them registered (owner round Y4: a reload drew `vcs-history`,
 * `workstream.work` and generic icons for as long as the plugins' UI took to register). A restored layout's first paint
 * wears them, and the registry's own replace them once it loaded; a kind this device never saw draws a quiet bar.
 */

export const KnownKinds = Schema.Record(Schema.String, Schema.Struct({ title: Schema.String, icon: Schema.optionalKey(Schema.String) }))
type KnownKinds = typeof KnownKinds.Type

const store = deviceStore('notrecode.panel-kinds', KnownKinds, {})

/** The registry's kinds as this cache keeps them, each under the title it draws (the person's name for it, if any). */
const of = (kinds: ReadonlyArray<{ readonly id: string; readonly title: string; readonly icon?: string | undefined }>): KnownKinds =>
  Object.fromEntries(kinds.map(kind => [kind.id, kind.icon === undefined ? { title: kind.title } : { title: kind.title, icon: kind.icon }]))

export class KindCache {
  /** The stored kinds by id: none when nothing is stored, the storage is unreadable or holds another shape. */
  static readonly read = (): KnownKinds => store.read()
  static readonly of = of
  static readonly same = (a: KnownKinds, b: KnownKinds): boolean => JSON.stringify(a) === JSON.stringify(b)
  static readonly remember = Command.make('RememberKnownKinds', { args: { kinds: KnownKinds } }, ({ kinds }) =>
    Effect.sync(() => store.write(kinds)).pipe(Effect.as(Component.noop)),
  )
}
