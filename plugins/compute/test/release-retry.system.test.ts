import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { Deferred, Effect, FileSystem, Path, Ref } from 'effect'
import {
  ComputeFailure,
  computeAdapterCreate,
  computeAdapterDestroy,
  computeAdapterStart,
  computeGet,
  computeProvision,
  computeRelease,
} from '../src/contracts.ts'
import { boot, coordinator, platformLayer, scratch } from './harness.ts'

const live = <A, E, R>(body: Effect.Effect<A, E, R>) => Effect.scoped(body).pipe(Effect.provide(platformLayer))

/** The provider API refuses the machine's first destroy attempts, then answers: a teardown that has to be resumed. */
const flakyDestroy = (options: { readonly refusals: Ref.Ref<number> }) =>
  definePlugin({
    id: 'flaky-destroy',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(computeAdapterDestroy).around({
        name: 'refuse',
        band: 'outermost',
        wrap: next => destroy =>
          Effect.flatMap(
            Ref.getAndUpdate(options.refusals, left => Math.max(0, left - 1)),
            left => (left > 0 ? Effect.fail(new ComputeFailure({ message: 'the provider answered 503', hint: 'retry the release' })) : next(destroy)),
          ),
      }),
    ]),
  })

/** Signals the first confirmed destroy, so a test waits on the event instead of polling. */
const destroyWatcher = (done: Deferred.Deferred<void>) =>
  definePlugin({
    id: 'destroy-watcher',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(computeAdapterDestroy).observe({
        name: 'done',
        tap: event => (event._tag === 'Succeeded' ? Effect.asVoid(Deferred.succeed(done, undefined)) : Effect.void),
      }),
    ]),
  })

/** The worker cannot start, after the machine was created: the provisioning fails and its machine must be undone. */
const brokenStart = definePlugin({
  id: 'broken-start',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(computeAdapterStart).around({
      name: 'refuse',
      band: 'outermost',
      wrap: () => () => Effect.fail(new ComputeFailure({ message: 'the image has no worker', hint: 'use another image' })),
    }),
  ]),
})

/** The adapter cannot create the machine at all: a failure with no resource to undo. */
const refusingCreation = definePlugin({
  id: 'refusing-creation',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(computeAdapterCreate).around({
      name: 'refuse',
      band: 'outermost',
      wrap: () => () => Effect.fail(new ComputeFailure({ message: 'the provider has no capacity', hint: 'try another provider' })),
    }),
  ]),
})

describe('compute release, retried after a failed teardown', () => {
  it.live(
    'a refused destroy leaves the machine draining with its cost unsettled, and the retry releases it once',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const refusals = yield* Ref.make(1)
          const kernel = yield* boot({ dir, coordinator: yield* coordinator, extra: [flakyDestroy({ refusals })] })
          yield* kernel.invoke(computeProvision, { provider: 'local', machineId: 'r1' })

          const refused = yield* Effect.flip(kernel.invoke(computeRelease, { machineId: 'r1', confirm: true }))
          assert.strictEqual(refused._tag, 'ComputeFailure')
          assert.include(refused._tag === 'ComputeFailure' ? refused.hint : '', 'notre compute release r1 --confirm')

          const stuck = yield* kernel.invoke(computeGet, { machineId: 'r1' })
          assert.strictEqual(stuck.state, 'draining')
          assert.isNull(stuck.releasedAt, 'the receipt stays open while the machine may still exist')
          assert.include(stuck.reason ?? '', 'destroy failed: the provider answered 503')
          // Nothing is settled on a teardown the provider did not confirm.
          assert.deepStrictEqual(
            (yield* kernel.invoke(usageReport, { groupBy: 'model' })).groups.map(group => group.key),
            [],
          )

          const released = yield* kernel.invoke(computeRelease, { machineId: 'r1', confirm: true })
          assert.strictEqual(released.state, 'released')
          assert.isNotNull(released.releasedAt)
          const first = (yield* kernel.invoke(usageReport, { groupBy: 'model' })).groups.map(group => [group.key, group.calls, group.costMicros])
          assert.deepStrictEqual(first, [['local', 1, released.costMicros]])

          // A repeated release of a released machine is a no-op: one receipt, settled once.
          assert.strictEqual((yield* kernel.invoke(computeRelease, { machineId: 'r1', confirm: true, reason: 'again' })).state, 'released')
          assert.deepStrictEqual(
            (yield* kernel.invoke(usageReport, { groupBy: 'model' })).groups.map(group => [group.key, group.calls, group.costMicros]),
            first,
          )
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          assert.isFalse(yield* fs.exists(path.join(dir.homes, 'r1')))
        }),
      ),
    // 4 s: one real worker joins the coordinator, and the kernel boots runs, compute and sqlite.
    4_000,
  )

  it.live(
    'a machine whose destroy failed is finished by the next boot, and its cost is settled once',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const fleet = yield* coordinator
          const refusals = yield* Ref.make(100)
          yield* Effect.scoped(
            Effect.gen(function* () {
              const first = yield* boot({ dir, coordinator: fleet, extra: [flakyDestroy({ refusals })] })
              yield* first.invoke(computeProvision, { provider: 'local', machineId: 'r2' })
              const refused = yield* Effect.flip(first.invoke(computeRelease, { machineId: 'r2', confirm: true }))
              assert.strictEqual(refused._tag, 'ComputeFailure')
              assert.strictEqual((yield* first.invoke(computeGet, { machineId: 'r2' })).state, 'draining')
            }),
          )
          // Lifetime B: boot reconciliation finishes the machine the provider refused to destroy.
          const destroyed = yield* Deferred.make<void>()
          const second = yield* boot({ dir, coordinator: fleet, extra: [destroyWatcher(destroyed)] })
          yield* Deferred.await(destroyed)
          const machine = yield* second.invoke(computeGet, { machineId: 'r2' })
          assert.strictEqual(machine.state, 'released')
          assert.isNotNull(machine.releasedAt)
          assert.deepStrictEqual(
            (yield* second.invoke(usageReport, { groupBy: 'model' })).groups.map(group => [group.key, group.calls, group.costMicros]),
            [['local', 1, machine.costMicros]],
          )
          assert.strictEqual((yield* second.invoke(computeRelease, { machineId: 'r2', confirm: true })).state, 'released')
        }),
      ),
    // 4 s: two kernel lifetimes on one sqlite file, and a real worker join in the first.
    4_000,
  )

  it.live(
    'a provisioning that fails after its machine was created is undone, and settles its cost after the destroy',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const kernel = yield* boot({ dir, coordinator: yield* coordinator, extra: [brokenStart] })
          const error = yield* Effect.flip(kernel.invoke(computeProvision, { provider: 'local', machineId: 'r3' }))
          assert.strictEqual(error._tag, 'ComputeFailure')
          const machine = yield* kernel.invoke(computeGet, { machineId: 'r3' })
          assert.strictEqual(machine.state, 'failed')
          assert.include(machine.reason ?? '', 'the image has no worker')
          assert.isNotNull(machine.releasedAt)
          assert.deepStrictEqual(
            (yield* kernel.invoke(usageReport, { groupBy: 'model' })).groups.map(group => [group.key, group.calls, group.costMicros]),
            [['local', 1, machine.costMicros]],
          )
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          assert.isFalse(yield* fs.exists(path.join(dir.homes, 'r3')))
          // The record is terminal: releasing it again changes nothing and settles nothing twice.
          assert.strictEqual((yield* kernel.invoke(computeRelease, { machineId: 'r3', confirm: true })).state, 'failed')
          assert.lengthOf((yield* kernel.invoke(usageReport, { groupBy: 'model' })).groups, 1)
        }),
      ),
    // 4 s: a real worker process path boots the kernel once.
    4_000,
  )

  it.live('a provisioning that fails before its machine exists is terminal, with nothing to retry', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const kernel = yield* boot({ dir, coordinator: yield* coordinator, extra: [refusingCreation] })
        const error = yield* Effect.flip(kernel.invoke(computeProvision, { provider: 'local', machineId: 'r4' }))
        assert.strictEqual(error._tag, 'ComputeFailure')
        const machine = yield* kernel.invoke(computeGet, { machineId: 'r4' })
        assert.strictEqual(machine.state, 'failed')
        assert.include(machine.reason ?? '', 'the provider has no capacity')
        assert.lengthOf((yield* kernel.invoke(usageReport, { groupBy: 'model' })).groups, 0)
      }),
    ),
  )
})
