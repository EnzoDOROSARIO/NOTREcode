import type { DurableObjectStorage } from '@cloudflare/workers-types'
import { Option, Schema } from 'effect'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * A wake a caller schedules: the instant it is due (epoch millis), the thread it belongs to, and an opaque JSON payload
 * its consumer interprets. The scheduler assigns the id.
 */
export const NewWake = Schema.Struct({
  at: Schema.Number,
  thread: Schema.String,
  payload: Schema.optional(Schema.Json),
})
export type NewWake = typeof NewWake.Type

/** A wake as stored: the request, its id, and the instant an alarm claimed it (`null` while it is still pending). */
export const Wake = Schema.Struct({
  id: Schema.String,
  at: Schema.Number,
  thread: Schema.String,
  payload: Schema.optional(Schema.Json),
  firedAt: Schema.NullOr(Schema.Number),
})
export type Wake = typeof Wake.Type

/** Wakes live in the Durable Object's own key-value storage, under one prefix so a list reads exactly them. */
const prefix = 'alarm.wake:'
const keyOf = (id: string) => `${prefix}${id}`
const decodeWake = Schema.decodeUnknownOption(Wake)

/**
 * The slice of Durable Object storage a step needs. A transaction satisfies it too, so a write and the alarm it needs
 * are armed in the same step.
 */
type AlarmStore = Pick<DurableObjectStorage, 'list' | 'setAlarm' | 'deleteAlarm'>

/** Every stored wake, oldest instant first. A row that does not decode is skipped rather than wedging every alarm. */
const stored = async (store: Pick<DurableObjectStorage, 'list'>): Promise<ReadonlyArray<Wake>> => {
  const rows = await store.list<unknown>({ prefix })
  const wakes: Array<Wake> = []
  for (const value of rows.values()) {
    const wake = decodeWake(value)
    if (Option.isSome(wake)) wakes.push(wake.value)
  }
  return wakes.sort((left, right) => left.at - right.at || left.id.localeCompare(right.id))
}

const pendingOf = (wakes: ReadonlyArray<Wake>) => wakes.filter(wake => wake.firedAt === null)

/**
 * Where a wake is in its lifecycle: `pending` until an alarm claims it, `claimed` from then until its consumer settles
 * it. Only the matching write may touch a row, so a refusal can never delete a row of the other phase.
 */
type Phase = 'pending' | 'claimed'
const phaseOf = (wake: Wake): Phase => (wake.firedAt === null ? 'pending' : 'claimed')

/**
 * Deletes the wake `id` when it is in `phase` and re-arms the alarm in the same transaction, so the row and the alarm
 * are always decided together. `false` when the id names nothing or names a wake in the other phase: the caller asked to
 * cancel a wake an alarm already handed over, or to settle one no alarm claimed, and neither may happen.
 */
const removeInPhase = (storage: Pick<DurableObjectStorage, 'transaction'>, id: string, phase: Phase): Promise<boolean> =>
  storage.transaction(async txn => {
    const row = decodeWake(await txn.get(keyOf(id)))
    if (Option.isNone(row) || phaseOf(row.value) !== phase) return false
    await txn.delete(keyOf(id))
    await arm(txn)
    return true
  })

/** Arms the object's one alarm for the earliest pending instant, or clears it when nothing is pending. */
const arm = async (store: AlarmStore): Promise<void> => {
  const earliest = pendingOf(await stored(store)).at(0)
  if (earliest === undefined) return store.deleteAlarm()
  return store.setAlarm(earliest.at)
}

/**
 * The alarm scheduler behind one Durable Object: wakes are rows in the object's own SQLite database, so they outlive
 * eviction, hibernation and a redeploy, and the object's single alarm is armed for the earliest pending instant. When
 * it fires, {@link AlarmScheduler.claim} marks every wake due at that instant in one transaction before anything is
 * delivered — the at-least-once guard: a retried alarm that runs again finds them claimed and delivers nothing twice.
 *
 * This is the Workers host for a timer: the triggers plugin's `timer` source is the same shape (one event per due
 * instant, missed instants fire once) and takes these wakes once a profile exposes it.
 */
export class AlarmScheduler {
  readonly #storage: DurableObjectStorage

  /** @param storage the Durable Object's storage; the wakes and the alarm both live in it. */
  constructor(storage: DurableObjectStorage) {
    this.#storage = storage
  }

  /** Every wake that has not been settled, oldest instant first, claimed ones included. */
  list(): Promise<ReadonlyArray<Wake>> {
    return stored(this.#storage)
  }

  /** Stores a wake and arms the alarm for the earliest pending instant; an instant already past fires on the next tick. */
  async schedule(request: NewWake): Promise<Wake> {
    const wake: Wake = { id: WallClock.randomId(), at: request.at, thread: request.thread, payload: request.payload, firedAt: null }
    await this.#storage.transaction(async txn => {
      await txn.put(keyOf(wake.id), wake)
      await arm(txn)
    })
    return wake
  }

  /**
   * Drops a wake that has not fired: `false` when the id names nothing, or names a wake an alarm already claimed — that
   * one is out of the caller's reach until its consumer settles it.
   */
  cancel(id: string): Promise<boolean> {
    return removeInPhase(this.#storage, id, 'pending')
  }

  /**
   * Claims every pending wake due at `now`, oldest first, and re-arms the alarm for the next one in the same
   * transaction, so a second alarm that runs after this one sees the wakes claimed and delivers nothing.
   */
  claim(now: number): Promise<ReadonlyArray<Wake>> {
    return this.#storage.transaction(async txn => {
      const due = pendingOf(await stored(txn))
        .filter(wake => wake.at <= now)
        .map(wake => ({ ...wake, firedAt: now }))
      for (const wake of due) await txn.put(keyOf(wake.id), wake)
      await arm(txn)
      return due
    })
  }

  /**
   * Removes a wake an alarm claimed once its consumer delivered it, so a settled wake leaves no row behind; `false` when
   * the id names nothing, or names a wake no alarm claimed — settling that one would drop it undelivered.
   */
  settle(id: string): Promise<boolean> {
    return removeInPhase(this.#storage, id, 'claimed')
  }
}
