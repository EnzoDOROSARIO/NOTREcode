import { Context, Effect } from 'effect'

/** One measured use recorded while a call ran under a lease (a `usage.record` the model call wrote). */
export interface LeaseUsage {
  readonly tokens: number
  readonly costMicros: number
  readonly measured: boolean
}

/**
 * The budget/lease slot of an invocation (gap R10), as Effect context rather than a kernel field: every operation
 * called inside `withLease` sees it, guards bound the call by it and usage taps attribute to it. It does not cross a
 * process or peer boundary on its own: `pools.execute` carries the signed lease in its input and the owner restores the
 * slot there. Absent (the default), the guards cost one context lookup.
 */
export interface LeaseSlot {
  readonly pool: string
  readonly lease: string
  readonly holder: string
  /** The capacity grant the spend counts against (the coordinator's `pool_grants` row); absent when the lease has none. */
  readonly grant?: string | undefined
  /** Receives each usage recorded under the lease, so the receipt is measured from the records, not guessed. */
  readonly record: (usage: LeaseUsage) => Effect.Effect<void>
}

export const CurrentLease = Context.Reference<LeaseSlot | undefined>('notrecode/pools/CurrentLease', { defaultValue: () => undefined })

export const withLease =
  (slot: LeaseSlot) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, CurrentLease, slot)
