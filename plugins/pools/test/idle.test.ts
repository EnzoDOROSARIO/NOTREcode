import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit, Schema } from 'effect'
import type { Lease } from '../src/contracts.ts'
import { IdleSharing, type PreemptionRequest } from '../src/idle.ts'
import { defaultIdleThreshold, defaultShare, PoolPolicy, ShareMode } from '../src/policy.ts'

/** One machine's reading: a fake implementation of the host-load seam, so nothing is mocked. */
const machine = (load: number, ownerRuns: number) => IdleSharing.readings(Effect.succeed({ load, ownerRuns }))

/** A reading a well-behaved caller must never take: dies if something asks the machine it should not. */
const neverAsked = (why: string) => IdleSharing.readings(Effect.die(new Error(why)))

const lease = (input: { readonly id: string; readonly holder: string; readonly state: Lease['state'] }): Lease => ({
  id: input.id,
  pool: 'team',
  resource: 'notre://zCoordinator/pool/team',
  offer: `offer-${input.id}`,
  holder: input.holder,
  issuedAt: 1_000,
  expiresAt: 61_000,
  limits: { calls: 2 },
  used: { units: 4, calls: 1 },
  state: input.state,
  signature: 'zSigned',
})

const request = (input: { readonly state?: Lease['state'] } = {}): PreemptionRequest => ({
  lease: lease({ id: 'lease-1', holder: 'bob', state: input.state ?? 'active' }),
  at: 5_000,
  receiptId: 'receipt-1',
  giver: 'alice',
  resource: 'compute',
  signer: 'did:key:zOwner',
})

describe('idle-only sharing and owner preemption', () => {
  it.effect('an idle pool refuses a lease while the owner runs on the machine, with the reason and the way back', () =>
    Effect.gen(function* () {
      const refusal = yield* IdleSharing.block({ pool: 'team', share: 'idle' }).pipe(Effect.provide(machine(0.2, 1)))
      assert.strictEqual(refusal?.reason, 'owner-running')
      assert.match(refusal?.message ?? '', /team is idle-only and its owner is running 1/)
      assert.match(refusal?.hint ?? '', /notre pools lease/)
    }),
  )

  it.effect('an idle pool refuses while the host is loaded, and admits below its threshold', () =>
    Effect.gen(function* () {
      const busy = yield* IdleSharing.block({ pool: 'team', share: 'idle' }).pipe(Effect.provide(machine(2.4, 0)))
      assert.strictEqual(busy?.reason, 'busy')
      assert.match(busy?.message ?? '', /load is 2\.40 per core \(threshold 1\)/)
      const idle = yield* IdleSharing.block({ pool: 'team', share: 'idle' }).pipe(Effect.provide(machine(0.2, 0)))
      assert.isUndefined(idle)
      const wider = yield* IdleSharing.block({ pool: 'team', share: 'idle', threshold: 2 }).pipe(Effect.provide(machine(1.4, 0)))
      assert.isUndefined(wider)
      const held = yield* IdleSharing.block({ pool: 'team', share: 'idle', threshold: 2 }).pipe(Effect.provide(machine(1.4, 2)))
      assert.strictEqual(held?.reason, 'owner-running')
    }),
  )

  it.effect('an always pool never asks the machine', () =>
    Effect.gen(function* () {
      const refusal = yield* IdleSharing.block({ pool: 'team', share: 'always' }).pipe(Effect.provide(neverAsked('an always pool must not read the machine')))
      assert.isUndefined(refusal)
    }),
  )

  it.effect('an owner run preempts a running lease: it ends preempted, with a zero receipt and a requeue notice', () =>
    Effect.gen(function* () {
      const preempted = yield* IdleSharing.preempt({ share: 'idle', requests: [request()] }).pipe(Effect.provide(machine(0.1, 1)))
      assert.lengthOf(preempted, 1)
      const [first] = preempted
      if (first === undefined) assert.fail('the owner run should have preempted the lease')
      assert.strictEqual(first.outcome, 'preempted')
      assert.strictEqual(first.lease.state, 'released')
      assert.strictEqual(first.receipt.outcome, 'preempted')
      assert.strictEqual(first.receipt.units, 0)
      assert.strictEqual(first.receipt.giver, 'alice')
      assert.strictEqual(first.receipt.taker, 'bob')
      assert.strictEqual(first.receipt.measuredBy, 'fleet.run')
      assert.strictEqual(first.notice.holder, 'bob')
      assert.match(first.notice.hint, /Requeue/)
    }),
  )

  it.effect('only an idle pool with an owner run on the machine preempts: an ended lease, an always pool and a quiet machine do not', () =>
    Effect.gen(function* () {
      const ended = yield* IdleSharing.preempt({ share: 'idle', requests: [request({ state: 'released' })] }).pipe(Effect.provide(machine(0.1, 1)))
      assert.deepEqual(ended, [])
      const always = yield* IdleSharing.preempt({ share: 'always', requests: [request()] }).pipe(
        Effect.provide(neverAsked('an always pool must not read the machine')),
      )
      assert.deepEqual(always, [])
      const quiet = yield* IdleSharing.preempt({ share: 'idle', requests: [request()] }).pipe(Effect.provide(machine(0.1, 0)))
      assert.deepEqual(quiet, [])
    }),
  )

  it.effect('a share mode defaults to always and one, and only its two words decode', () =>
    Effect.gen(function* () {
      assert.strictEqual(defaultShare, 'always')
      assert.strictEqual(defaultIdleThreshold, 1)
      assert.strictEqual(Schema.decodeUnknownSync(ShareMode)('idle'), 'idle')
      const unknown = yield* Effect.exit(Schema.decodeUnknownEffect(ShareMode)('sometimes'))
      assert.isTrue(Exit.isFailure(unknown))
    }),
  )

  it.effect('the policy reads the same two numbers, so a lease and a preemption cannot disagree', () =>
    Effect.sync(() => {
      assert.strictEqual(PoolPolicy.idleBlock({ share: 'idle', threshold: 1, load: 0.5, ownerRuns: 0 }), undefined)
      assert.strictEqual(PoolPolicy.idleBlock({ share: 'idle', threshold: 1, load: 0.5, ownerRuns: 1 }), 'owner-running')
      assert.strictEqual(PoolPolicy.idleBlock({ share: 'idle', threshold: 1, load: 1, ownerRuns: 0 }), 'busy')
      assert.strictEqual(PoolPolicy.idleBlock({ share: 'always', threshold: 1, load: 99, ownerRuns: 9 }), undefined)
      assert.isTrue(PoolPolicy.preempts({ share: 'idle', ownerRuns: 1 }))
      assert.isFalse(PoolPolicy.preempts({ share: 'idle', ownerRuns: 0 }))
      assert.isFalse(PoolPolicy.preempts({ share: 'always', ownerRuns: 3 }))
    }),
  )
})
