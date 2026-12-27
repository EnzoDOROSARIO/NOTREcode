import { Verdict } from '@notrecode/kernel/contribution'
import { callerIsPerson, CurrentInvocation } from '@notrecode/kernel/invocation'
import { Context, Effect, Option } from 'effect'
import { ConfigStore, ConfigStoreFailure, type ConfigStoreShape } from './services.ts'

interface SettingRefusal {
  readonly message: string
  readonly hint: string
}

/** The change of the settings a guard follows before anyone is asked about it, and what it was refused. */
interface Rehearsal {
  refused: SettingRefusal | undefined
}

const Current = Context.Reference<Rehearsal | undefined>('notrecode/runtime-contracts/SettingsRehearsal', { defaultValue: () => undefined })

/** The stores that keep to a rehearsal; a change through any other store is not followed, because it would be written. */
const keeping = new WeakSet<ConfigStoreShape>()

/** Marks a store whose every write goes through `write` below. */
const kept = (store: ConfigStoreShape): ConfigStoreShape => {
  keeping.add(store)

  return store
}

/** Notes a refusal for the guard that follows this change, if one does. */
const refuse = <R extends SettingRefusal>(refused: R): Effect.Effect<R> =>
  Effect.map(Current, rehearsal => {
    if (rehearsal !== undefined) rehearsal.refused ??= refused

    return refused
  })

/** Writes, or stops there while a guard follows the change: every check has passed by then and the file stays as it is. */
const write = (location: string, change: Effect.Effect<void, ConfigStoreFailure>): Effect.Effect<void, ConfigStoreFailure> =>
  Effect.flatMap(Current, rehearsal =>
    rehearsal === undefined ? change : Effect.fail(new ConfigStoreFailure({ location, message: 'this was only a check', hint: 'Nothing was written.' })),
  )

/**
 * What a call that changes settings will be refused, as the verdict of a guard, so nobody says yes to a call that is
 * refused after it: the change runs up to the first file it would write. A call a plugin makes for its own operation
 * (`Participants.asPartOf`) asks nobody, so it keeps its own refusal.
 */
const verdict = Effect.fn('settings change rehearse')(function* <A, E, R>(store: Option.Option<ConfigStoreShape>, change: Effect.Effect<A, E, R>) {
  const { participant } = yield* CurrentInvocation
  if (participant.kind === 'service' || !Option.exists(store, each => keeping.has(each)) || (yield* callerIsPerson)) return Verdict.allow
  const rehearsal: Rehearsal = { refused: undefined }
  yield* Effect.exit(Effect.provideService(change, Current, rehearsal))
  const { refused } = rehearsal

  return refused === undefined ? Verdict.allow : Verdict.deny(`${refused.message}. ${refused.hint}`)
})

/** The runtime's store, for a plugin whose operation changes settings through another one. */
const store = Effect.serviceOption(ConfigStore)

export class SettingsRehearsal {
  static readonly kept = kept
  static readonly refuse = refuse
  static readonly write = write
  static readonly verdict = verdict
  static readonly store = store
}
