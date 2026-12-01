import { Schema } from 'effect'
import type { Capacity, LeaseNeed, LeaseUsed, Lease, Offer, Reciprocity } from './contracts.ts'

/**
 * How a pool lends what its members offer: `always` whenever a slot is free, `idle` only while the owner's machine is
 * quieter than `pools.idle.threshold`, so the owner never queues behind someone else's work.
 */
export const ShareMode = Schema.Literals(['always', 'idle'])
export type ShareMode = typeof ShareMode.Type

/** Pools share whenever a slot is free unless an owner asked for idle-only. */
export const defaultShare: ShareMode = 'always'

/**
 * `pools.idle.threshold`: the load per core, and the number of the owner's own runs, that an `idle` pool must stay
 * below to lend a slot. At 1 the machine lends nothing while the owner runs anything and nothing at full load.
 */
export const defaultIdleThreshold = 1

/** How a use turns into normalized units, so a token and a CPU-second can sit in one ledger. */
export interface UnitRates {
  /** Units per model token (input + output). Default 1. */
  readonly token: number
  /** Units per slot-second of compute. Default 1000. */
  readonly slotSecond: number
}

export const defaultRates: UnitRates = { token: 1, slotSecond: 1_000 }

/** Units, matching, ranking and lease checks: pure functions the plugin and its tests share. */
export class PoolPolicy {
  static readonly unitsOf = (options: { readonly rates: UnitRates; readonly price: number; readonly tokens: number; readonly slotMillis: number }) =>
    Math.ceil((options.tokens * options.rates.token + (options.slotMillis / 1_000) * options.rates.slotSecond) * options.price)

  private static readonly modelMatches = (offered: string, wanted: string) =>
    offered === wanted || (offered.endsWith('/*') && wanted.startsWith(offered.slice(0, -1)))

  /** Whether an offer can serve a need: a model it covers, or every compute label it carries. */
  static readonly serves = (capacity: Capacity, need: LeaseNeed) => {
    if (capacity._tag === 'Model' && need._tag === 'Model') return PoolPolicy.modelMatches(capacity.model, need.model)
    if (capacity._tag === 'Compute' && need._tag === 'Compute') return (need.labels ?? []).every(label => capacity.labels.includes(label))
    return false
  }

  /** The built-in policies; `pools.rank` impls call them. Ties break on the offer id, so the order is stable. */
  private static readonly byId = (left: Offer, right: Offer) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)

  static readonly rankCheapest = (candidates: ReadonlyArray<{ readonly offer: Offer; readonly load: number }>) =>
    [...candidates]
      .sort((left, right) => left.offer.price - right.offer.price || left.load - right.load || PoolPolicy.byId(left.offer, right.offer))
      .map(entry => entry.offer.id)

  static readonly rankLeastLoaded = (candidates: ReadonlyArray<{ readonly offer: Offer; readonly load: number }>) =>
    [...candidates]
      .sort((left, right) => left.load - right.load || left.offer.price - right.offer.price || PoolPolicy.byId(left.offer, right.offer))
      .map(entry => entry.offer.id)

  /** The holder's own offers first (use what you gave before taking), then cheapest. */
  static readonly rankOwnerFirst = (holder: string, candidates: ReadonlyArray<{ readonly offer: Offer; readonly load: number }>) => {
    const cheapest = PoolPolicy.rankCheapest(candidates)
    const own = new Set(candidates.filter(entry => entry.offer.owner === holder).map(entry => entry.offer.id))
    return [...cheapest.filter(id => own.has(id)), ...cheapest.filter(id => !own.has(id))]
  }

  /** The member who has given the fewest units lends next, so no one carries the pool; ties break as `least-loaded`. */
  static readonly rankFairShare = (candidates: ReadonlyArray<{ readonly offer: Offer; readonly load: number }>, given: Readonly<Record<string, number>>) =>
    [...candidates]
      .sort(
        (left, right) =>
          (given[left.offer.owner] ?? 0) - (given[right.offer.owner] ?? 0) ||
          left.load - right.load ||
          left.offer.price - right.offer.price ||
          PoolPolicy.byId(left.offer, right.offer),
      )
      .map(entry => entry.offer.id)

  /**
   * Why an `idle` pool may not lend a slot right now, or `undefined` when it may. The owner's own work comes first: a
   * machine the owner is using is not idle, whatever its load says. `always` never looks at the machine.
   */
  static readonly idleBlock = (options: {
    readonly share: ShareMode
    readonly threshold: number
    readonly load: number
    readonly ownerRuns: number
  }): 'busy' | 'owner-running' | undefined => {
    if (options.share === 'always') return undefined
    if (options.ownerRuns >= options.threshold) return 'owner-running'
    if (options.load >= options.threshold) return 'busy'
    return undefined
  }

  /** Whether an owner run starting on the machine ends the leases an `idle` pool lends: any run of the owner's does. */
  static readonly preempts = (options: { readonly share: ShareMode; readonly ownerRuns: number }) => options.share === 'idle' && options.ownerRuns > 0

  /** What reciprocity still lets a member take: `k × given + grace − taken`, never below 0. */
  static readonly allowanceOf = (policy: Reciprocity, totals: { readonly given: number; readonly taken: number }) =>
    Math.max(0, Math.floor(policy.k * totals.given + policy.grace - totals.taken))

  /** Why a lease cannot take another use, or `undefined` when it can. */
  static readonly leaseBlock = (lease: Pick<Lease, 'state' | 'expiresAt' | 'limits'> & { readonly used: LeaseUsed }, now: number) => {
    if (lease.state === 'released') return 'released' as const
    if (lease.state === 'expired' || now >= lease.expiresAt) return 'expired' as const
    if (lease.state === 'exhausted') return 'exhausted' as const
    if (lease.limits.calls !== undefined && lease.used.calls >= lease.limits.calls) return 'exhausted' as const
    if (lease.limits.units !== undefined && lease.used.units >= lease.limits.units) return 'exhausted' as const
    return undefined
  }

  /** Prompt characters / 4 plus the bounded output: the units a model call is checked against before it runs. */
  static readonly estimateModelTokens = (request: {
    readonly system?: string | undefined
    readonly messages: ReadonlyArray<unknown>
    readonly maxOutputTokens?: number | undefined
  }) => Math.ceil(((request.system ?? '').length + JSON.stringify(request.messages).length) / 4) + (request.maxOutputTokens ?? 0)
}
