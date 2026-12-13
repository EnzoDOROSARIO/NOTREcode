import { Context, Effect, Layer } from 'effect'
import type { Lease, ReceiptBody } from './contracts.ts'
import { defaultIdleThreshold, PoolPolicy, type ShareMode } from './policy.ts'

/** The owner's machine as a pool sees it: the load average per core, and the owner's own runs that are running now. */
export interface HostLoad {
  readonly load: number
  readonly ownerRuns: number
}

/**
 * Where that reading comes from: the installation's load average and the runs plugin's active runs for the owner. A
 * machine that cannot be asked answers `{ load: 0, ownerRuns: 0 }`, which shares like `always`.
 */
export interface HostReadingsShape {
  readonly read: Effect.Effect<HostLoad>
}

export class HostReadings extends Context.Service<HostReadings, HostReadingsShape>()('notrecode/pools/HostReadings') {}

/** Why an `idle` pool refused a lease, and what its holder can do about it. */
export interface IdleBlock {
  readonly reason: 'busy' | 'owner-running'
  readonly message: string
  readonly hint: string
}

/** What a preempted lease's holder is told, and what they can do next. */
interface Notice {
  readonly holder: string
  readonly message: string
  readonly hint: string
}

/** The receipt a preemption writes: the lease ended with nothing charged, so the holder keeps what it paid for. */
type PreemptionReceipt = ReceiptBody & { readonly outcome: 'preempted' }

export interface Preemption {
  readonly pool: string
  readonly outcome: 'preempted'
  /** The lease, ended: its holder may not use it again. */
  readonly lease: Lease
  readonly holder: string
  readonly at: number
  readonly receipt: PreemptionReceipt
  readonly notice: Notice
}

/** One lease to end, with the identity the owner's installation mints: the receipt id and its signing key. */
export interface PreemptionRequest {
  readonly lease: Lease
  readonly at: number
  readonly receiptId: string
  /** The member who gave the capacity: the offer's owner. */
  readonly giver: string
  readonly resource: 'compute' | 'model'
  /** The installation that runs the offer and signs the receipt. */
  readonly signer: string
}

/**
 * Idle-only sharing and owner preemption: when an `idle` pool may lend a slot, and what an owner run starting costs the
 * leases it already lent. Both decisions come from `PoolPolicy` over one reading of the machine, so a lease and a
 * preemption cannot disagree.
 */
export class IdleSharing {
  /** The reading an installation or a test provides; nothing else in the plugin reads the machine. */
  static readonly readings = (read: Effect.Effect<HostLoad>): Layer.Layer<HostReadings> => Layer.succeed(HostReadings, { read })

  /**
   * Whether an `idle` pool may lend a slot right now: `undefined` when it may, otherwise the reason and the way back. An
   * `always` pool never asks the machine, so the fast path costs no context lookup.
   */
  static readonly block = (options: {
    readonly pool: string
    readonly share: ShareMode
    readonly threshold?: number | undefined
  }): Effect.Effect<IdleBlock | undefined, never, HostReadings> =>
    Effect.gen(function* () {
      if (options.share === 'always') return undefined
      const threshold = options.threshold ?? defaultIdleThreshold
      const host = yield* (yield* HostReadings).read

      const reason = PoolPolicy.idleBlock({ share: options.share, threshold, load: host.load, ownerRuns: host.ownerRuns })
      if (reason === undefined) return undefined
      return {
        reason,
        message:
          reason === 'owner-running'
            ? `${options.pool} is idle-only and its owner is running ${host.ownerRuns} on this machine`
            : `${options.pool} is idle-only and this machine's load is ${host.load.toFixed(2)} per core (threshold ${threshold})`,
        hint: `Wait for the owner's work to finish and take a lease again (\`notre pools lease ${options.pool}\`), or lease another offer (\`notre pools offers ${options.pool}\`).`,
      }
    })

  /** Ends an `active` lease with a `preempted` receipt that charges nothing; `undefined` for a lease that already ended. */
  static readonly preemptionOf = (request: PreemptionRequest): Preemption | undefined => {
    if (request.lease.state !== 'active') return undefined
    return {
      pool: request.lease.pool,
      outcome: 'preempted',
      lease: { ...request.lease, state: 'released' },
      holder: request.lease.holder,
      at: request.at,
      receipt: {
        id: request.receiptId,
        pool: request.lease.pool,
        lease: request.lease.id,
        offer: request.lease.offer,
        giver: request.giver,
        taker: request.lease.holder,
        resource: request.resource,
        measuredBy: request.resource === 'compute' ? 'fleet.run' : 'usage.record',
        measured: true,
        tokens: 0,
        costMicros: 0,
        slotMillis: 0,
        units: 0,
        at: request.at,
        signer: request.signer,
        outcome: 'preempted',
      },
      notice: {
        holder: request.lease.holder,
        message: `${request.lease.pool} took ${request.lease.offer} back: its owner started a run on the machine`,
        hint: `Requeue once the owner's run ends: \`notre pools lease ${request.lease.pool}\` takes an offer again, and nothing was charged for this preemption.`,
      },
    }
  }

  /**
   * What an owner run starting costs a pool's running leases: on an `idle` pool every active lease ends `preempted`, so
   * the owner gets its own machine back. An `always` pool shares straight through the owner's work, and a quiet machine
   * ends nothing.
   */
  static readonly preempt = (options: {
    readonly share: ShareMode
    readonly requests: ReadonlyArray<PreemptionRequest>
  }): Effect.Effect<ReadonlyArray<Preemption>, never, HostReadings> =>
    Effect.gen(function* () {
      if (options.share === 'always') return []
      const host = yield* (yield* HostReadings).read

      if (!PoolPolicy.preempts({ share: options.share, ownerRuns: host.ownerRuns })) return []
      const preemptions: Array<Preemption> = []
      for (const request of options.requests) {
        const preemption = IdleSharing.preemptionOf(request)
        if (preemption !== undefined) preemptions.push(preemption)
      }
      return preemptions
    })
}
