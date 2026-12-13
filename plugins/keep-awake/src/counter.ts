import { Clock, Effect, Option, Ref, Semaphore } from 'effect'
import type { KeepAwakeHolder, KeepAwakeStatus } from './contracts.ts'
import type { InhibitorHandle, SleepInhibitorShape } from './inhibitor.ts'

/** One piece of work asking the machine to stay awake: what it is, which operation it calls and on what. */
export interface KeepAwakeWork {
  /** Stable per work; a second retain of the same key counts as another holder of it. */
  readonly key: string
  /** What the work is, in user terms: `a run in flight`. */
  readonly label: string
  /** The operation the work calls. */
  readonly operation: string
  /** The run, worker or thread it belongs to; null when the operation's input names none. */
  readonly subject: string | null
}

/** How the counter behaves: whether it may hold at all, and what one hold asks the platform for. */
export interface KeepAwakeOptions {
  readonly inhibitor: SleepInhibitorShape
  /** False (`mode: off`) keeps the count but never asks the platform: status stays reportable and holds nothing. */
  readonly enabled: boolean
  readonly keepDisplayAwake: boolean
  readonly systemSleepOnAc: boolean
}

export interface KeepAwakeShape {
  /** One holder of an inhibitor: the first retain holds the OS assertion, later ones join it. */
  readonly retain: (work: KeepAwakeWork) => Effect.Effect<void>
  /** Gives up one holder of `key`: the last release at zero releases the assertion. Unknown keys are ignored. */
  readonly release: (key: string) => Effect.Effect<void>
  /** Who holds the inhibitor and why, oldest first. */
  readonly status: Effect.Effect<KeepAwakeStatus>
}

interface Held {
  readonly holder: KeepAwakeHolder
  /** How many pieces of work named this key; it goes when the last one releases. */
  readonly count: number
}

/** The reason the platform tool records: the work's own words, never its command line or its paths. */
const reasonOf = (holder: KeepAwakeHolder): string => `${holder.label} (${holder.operation})`

/**
 * The reference-counted sleep inhibitor: the first piece of work to start holds one OS assertion, the last piece to
 * finish releases it, and `status` says who holds it and why. Transitions run one at a time, so N concurrent starts
 * still hold one child and a release racing a retain cannot release the assertion the new work now needs.
 */
export const makeKeepAwake = (options: KeepAwakeOptions) =>
  Effect.gen(function* () {
    const gate = yield* Semaphore.make(1)
    const held = yield* Ref.make<ReadonlyMap<string, Held>>(new Map())
    const handle = yield* Ref.make<Option.Option<InhibitorHandle>>(Option.none())

    /** Holds the assertion when nothing held it: the only place the platform is asked. */
    const acquire = Effect.gen(function* () {
      if (!options.enabled) return
      if (Option.isSome(yield* Ref.get(handle))) return
      const oldest = oldestHolder(yield* Ref.get(held))
      if (Option.isNone(oldest)) return
      const started = yield* options.inhibitor.hold({
        reason: reasonOf(oldest.value),
        keepDisplayAwake: options.keepDisplayAwake,
        systemSleepOnAc: options.systemSleepOnAc,
      })
      yield* Ref.set(handle, Option.some(started))
    })

    /** Releases the assertion when the last holder went. */
    const drop = Effect.gen(function* () {
      if ((yield* Ref.get(held)).size > 0) return
      const current = yield* Ref.get(handle)
      if (Option.isNone(current)) return
      yield* Ref.set(handle, Option.none())
      yield* current.value.release
    })

    /** What this generation holds goes with it: closing the plugin's scope releases the assertion, whatever is in flight. */
    yield* Effect.addFinalizer(() =>
      Effect.flatMap(Ref.get(handle), current => {
        if (Option.isNone(current)) return Effect.void
        return current.value.release
      }),
    )

    const retain = (work: KeepAwakeWork) =>
      gate.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(held)
          const existing = current.get(work.key)
          if (existing !== undefined) {
            yield* Ref.set(held, new Map(current).set(work.key, { holder: existing.holder, count: existing.count + 1 }))
          } else {
            const holder: KeepAwakeHolder = {
              key: work.key,
              label: work.label,
              operation: work.operation,
              subject: work.subject,
              since: yield* Clock.currentTimeMillis,
            }
            yield* Ref.set(held, new Map(current).set(work.key, { holder, count: 1 }))
          }
          yield* acquire
        }),
      )

    const release = (key: string) =>
      gate.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(held)
          const existing = current.get(key)
          if (existing === undefined) return
          const remaining = existing.count - 1
          const next = new Map(current)
          if (remaining > 0) next.set(key, { holder: existing.holder, count: remaining })
          else next.delete(key)
          yield* Ref.set(held, next)
          yield* drop
        }),
      )

    const status = Effect.gen(function* () {
      const current = yield* Ref.get(held)
      const unavailable = yield* options.inhibitor.unavailable

      return {
        enabled: options.enabled,
        inhibited: Option.isSome(yield* Ref.get(handle)),
        inhibitor: options.inhibitor.kind,
        keepDisplayAwake: options.keepDisplayAwake,
        unavailable: Option.match(unavailable, {
          onNone: () => null,
          onSome: failure => `${failure.summary} ${failure.hint}`,
        }),
        holders: [...current.values()].map(item => item.holder).sort((left, right) => left.since - right.since),
      } satisfies KeepAwakeStatus
    })

    return { retain, release, status } satisfies KeepAwakeShape
  })

/** The oldest holder's own words: the reason passed to the platform when the assertion starts. */
const oldestHolder = (held: ReadonlyMap<string, Held>): Option.Option<KeepAwakeHolder> =>
  Option.fromUndefinedOr([...held.values()].map(item => item.holder).sort((left, right) => left.since - right.since)[0])
