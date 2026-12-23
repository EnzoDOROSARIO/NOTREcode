import { assert, describe, it } from '@effect/vitest'
import type { RecoveryReport, runsLease } from '@notrecode/runs/contracts'
import { Clock, Deferred, Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { bootRecovery } from '../src/boot-recovery.ts'

type RunLease = typeof runsLease.output.Type

const leaseMillis = 15_000

/** A journal of leases on the test's clock: `held` runs are renewed every 5 s by a live owner, any other is what the test set. */
const journal = Effect.sync(() => {
  const held = new Set<string>()
  const rows = new Map<string, RunLease>()
  let passes = 0
  let reads = 0
  const set = (row: Partial<RunLease> & { readonly runId: string }) =>
    rows.set(row.runId, { state: 'running', epoch: 1, owner: 'another process', leaseUntil: null, ...rows.get(row.runId), ...row })
  /** `ms` of the test's clock, with every held lease renewed each 5 s as its owner would. */
  const live = (ms: number) =>
    Effect.gen(function* () {
      for (let passed = 0; passed < ms; passed += 5_000) {
        const now = yield* Clock.currentTimeMillis
        for (const runId of held) set({ runId, leaseUntil: now + leaseMillis })
        yield* TestClock.adjust(5_000)
      }
    })
  const recover = Effect.gen(function* () {
    passes += 1
    const now = yield* Clock.currentTimeMillis
    const leased: Array<RecoveryReport['leased'][number]> = []
    for (const row of rows.values()) {
      if (row.state !== 'running' && row.state !== 'queued') continue
      if (row.leaseUntil !== null && row.leaseUntil > now) leased.push({ runId: row.runId, owner: row.owner ?? 'another process', until: row.leaseUntil })
      else set({ runId: row.runId, state: 'completed', owner: 'this process', leaseUntil: null })
    }

    return { resumed: [], drifted: [], failed: [], leased, parked: [] } satisfies RecoveryReport
  })
  const lease = (runId: string) =>
    Effect.suspend(() => {
      reads += 1
      const row = rows.get(runId)

      return row === undefined ? Effect.fail('no such run') : Effect.succeed(row)
    })

  return { held, set, live, recover, lease, rows, counts: () => ({ passes, reads }) }
})

describe('the watch over the leases of other processes', () => {
  it.effect('two owners that keep their leases for ten minutes cost one pass and a read per lease and deadline', () =>
    Effect.gen(function* () {
      const { held, live, recover, lease, set, counts } = yield* journal
      held.add('serve').add('daemon')
      for (const runId of held) set({ runId, leaseUntil: leaseMillis })
      const { first } = yield* bootRecovery({ recover, lease })
      assert.lengthOf((yield* first).leased, 2)

      yield* live(600_000)
      assert.strictEqual(counts().passes, 1, 'a renewed lease never costs a pass')
      assert.isAtLeast(counts().reads, 2 * 30, 'both leases are still watched')
      assert.isAtMost(counts().reads, 2 * 60)
    }),
  )

  for (const state of ['running', 'queued'] as const)
    it.effect(`a ${state} run whose lease ends is taken over by exactly one more pass`, () =>
      Effect.gen(function* () {
        const { held, live, recover, lease, rows, set, counts } = yield* journal
        held.add('dies').add('lives')
        for (const runId of held) set({ runId, state, leaseUntil: leaseMillis })
        yield* bootRecovery({ recover, lease })
        yield* live(60_000)
        assert.strictEqual(counts().passes, 1)

        held.delete('dies')
        yield* live(60_000)
        assert.strictEqual(rows.get('dies')?.owner, 'this process')
        assert.strictEqual(rows.get('lives')?.owner, 'another process')
        assert.strictEqual(counts().passes, 2)
      }),
    )

  it.effect('a run that settled and was released is dropped without a pass, and the watch ends with the last one', () =>
    Effect.gen(function* () {
      const { live, recover, lease, set, counts } = yield* journal
      set({ runId: 'one', leaseUntil: leaseMillis })
      yield* bootRecovery({ recover, lease })
      yield* live(5_000)
      set({ runId: 'one', state: 'completed', owner: null, leaseUntil: null })
      yield* live(600_000)
      assert.deepStrictEqual(counts(), { passes: 1, reads: 1 })
    }),
  )

  it.effect('a released lease and a lease that cannot be read each get one pass', () =>
    Effect.gen(function* () {
      const { live, recover, lease, set, counts } = yield* journal
      set({ runId: 'released', leaseUntil: leaseMillis })
      yield* bootRecovery({ recover, lease })
      yield* live(5_000)
      set({ runId: 'released', owner: null, leaseUntil: null })
      yield* live(60_000)
      assert.deepStrictEqual(counts(), { passes: 2, reads: 1 })

      const unreadable = yield* journal
      const passed = yield* Deferred.make<void>()
      unreadable.set({ runId: 'unreadable', leaseUntil: (yield* Clock.currentTimeMillis) + leaseMillis })
      yield* bootRecovery({
        recover: Effect.tap(unreadable.recover, report => (report.leased.length === 0 ? Deferred.succeed(passed, undefined) : Effect.void)),
        lease: () => Effect.fail('the journal is busy'),
      })
      yield* TestClock.adjust(leaseMillis)
      yield* Deferred.await(passed)
      assert.strictEqual(unreadable.counts().passes, 2)
    }),
  )
})
