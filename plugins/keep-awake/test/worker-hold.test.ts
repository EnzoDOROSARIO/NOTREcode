import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Deferred, Effect, Fiber, Option, Ref } from 'effect'
import type { SleepInhibitorShape } from '../src/inhibitor.ts'
import { WorkerHold } from '../src/worker-hold.ts'

/** A real inhibitor service substituted for the platform's tool: it counts what it was asked to hold and release. */
const fakeInhibitor = () =>
  Effect.gen(function* () {
    const holds = yield* Ref.make(0)
    const releases = yield* Ref.make(0)
    const reasons = yield* Ref.make<ReadonlyArray<string>>([])

    const service: SleepInhibitorShape = {
      kind: 'caffeinate',
      unavailable: Effect.succeed(Option.none()),
      hold: request =>
        Effect.gen(function* () {
          yield* Ref.update(holds, count => count + 1)
          yield* Ref.update(reasons, list => [...list, request.reason])

          return { release: Ref.update(releases, count => count + 1) }
        }),
    }
    return { service, holds: () => Ref.get(holds), releases: () => Ref.get(releases), reasons: () => Ref.get(reasons) }
  })

/** What `keepAwake.status` shows for a holder: no command line, no path, and the worker the work belongs to. */
const shown = (status: { readonly holders: ReadonlyArray<{ label: string; operation: string; subject: string | null }> }) =>
  status.holders.map(holder => ({ label: holder.label, operation: holder.operation, subject: holder.subject }))

describe('a worker holds the machine awake while it works', () => {
  it.live('a shard running on the worker holds one assertion for its length, then gives it back', () =>
    Effect.gen(function* () {
      const fake = yield* fakeInhibitor()
      const keepAwake = yield* WorkerHold.make({ inhibitor: fake.service })
      const answered = yield* WorkerHold.hold(
        keepAwake,
        WorkerHold.workOf('worker-1', 'RunShard'),
      )(
        Effect.gen(function* () {
          assert.strictEqual(yield* fake.holds(), 1, 'the machine is held while the shard runs')
          assert.deepStrictEqual(shown(yield* keepAwake.status), [
            { label: 'a test shard running on this worker', operation: 'tests.run', subject: 'worker-1' },
          ])

          return 'the shard answered'
        }),
      )
      assert.strictEqual(answered, 'the shard answered', 'the hold never changes what the work answers')
      assert.strictEqual(yield* fake.releases(), 1, 'the end of the shard gives the assertion back')
      assert.deepStrictEqual((yield* keepAwake.status).holders, [])
      assert.deepStrictEqual(yield* fake.reasons(), ['a test shard running on this worker (tests.run)'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a command and a remote turn hold it too, and a frame that is not work holds nothing', () =>
    Effect.gen(function* () {
      const fake = yield* fakeInhibitor()
      const keepAwake = yield* WorkerHold.make({ inhibitor: fake.service })
      for (const [frame, expected] of [
        ['RunCommand', { label: 'a command running on this worker', operation: 'fleet.exec' }],
        ['RunStream', { label: 'a remote turn running on this worker', operation: 'runs.drive' }],
      ] as const) {
        yield* WorkerHold.hold(
          keepAwake,
          WorkerHold.workOf('worker-1', frame),
        )(
          Effect.gen(function* () {
            assert.deepStrictEqual(shown(yield* keepAwake.status), [{ ...expected, subject: 'worker-1' }])
          }),
        )
        assert.deepStrictEqual((yield* keepAwake.status).holders, [], `${frame} released what it held`)
      }
      assert.strictEqual(yield* fake.releases(), 2)
      assert.deepStrictEqual(yield* fake.reasons(), ['a command running on this worker (fleet.exec)', 'a remote turn running on this worker (runs.drive)'])
      // Frames that are bookkeeping, not work: nothing to hold for, so the worker never asks the platform.
      for (const frame of ['Prepare', 'Blobs', 'Release', 'Welcome', 'Denied', 'Cancel'])
        assert.isNull(WorkerHold.workOf('worker-1', frame), `${frame} is not work`)
      const before = yield* fake.holds()
      yield* WorkerHold.hold(keepAwake, WorkerHold.workOf('worker-1', 'Prepare'))(Effect.void)
      assert.strictEqual(yield* fake.holds(), before, 'a bookkeeping frame asks for no assertion')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('two pieces of work at once still hold the one assertion, and the last one releases it', () =>
    Effect.gen(function* () {
      const fake = yield* fakeInhibitor()
      const keepAwake = yield* WorkerHold.make({ inhibitor: fake.service })
      const shardStarted = yield* Deferred.make<void>()
      const shardRelease = yield* Deferred.make<void>()
      const turnStarted = yield* Deferred.make<void>()
      const turnRelease = yield* Deferred.make<void>()
      const shard = yield* Effect.forkChild(
        WorkerHold.hold(
          keepAwake,
          WorkerHold.workOf('worker-1', 'RunShard'),
        )(Effect.andThen(Deferred.succeed(shardStarted, undefined), Deferred.await(shardRelease))),
      )
      const turn = yield* Effect.forkChild(
        WorkerHold.hold(
          keepAwake,
          WorkerHold.workOf('worker-1', 'RunStream'),
        )(Effect.andThen(Deferred.succeed(turnStarted, undefined), Deferred.await(turnRelease))),
      )
      yield* Deferred.await(shardStarted)
      yield* Deferred.await(turnStarted)
      assert.strictEqual(yield* fake.holds(), 1, 'one machine, one assertion, however much work runs')
      yield* Deferred.succeed(shardRelease, undefined)
      yield* Fiber.join(shard)
      assert.strictEqual(yield* fake.releases(), 0, 'the turn still running keeps it')
      yield* Deferred.succeed(turnRelease, undefined)
      yield* Fiber.join(turn)
      assert.strictEqual(yield* fake.releases(), 1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('gives the assertion back when the work fails, and when the worker stops with work still in flight', () =>
    Effect.gen(function* () {
      const fake = yield* fakeInhibitor()
      const exited = yield* Effect.exit(
        Effect.scoped(WorkerHold.make({ inhibitor: fake.service })).pipe(
          Effect.flatMap(keepAwake => WorkerHold.hold(keepAwake, WorkerHold.workOf('worker-1', 'RunCommand'))(Effect.fail('the command failed'))),
        ),
      )
      assert.strictEqual(exited._tag, 'Failure')
      assert.strictEqual(yield* fake.releases(), 1, 'a failing command still gives the assertion back')
      yield* Effect.scoped(
        Effect.gen(function* () {
          const keepAwake = yield* WorkerHold.make({ inhibitor: fake.service })
          const running = yield* Deferred.make<void>()
          const gate = yield* Deferred.make<void>()
          yield* Effect.forkChild(
            WorkerHold.hold(
              keepAwake,
              WorkerHold.workOf('worker-1', 'RunStream'),
            )(Effect.andThen(Deferred.succeed(running, undefined), Deferred.await(gate))).pipe(Effect.ignore),
          )
          yield* Deferred.await(running)
          assert.strictEqual(yield* fake.releases(), 1)
        }),
      )
      assert.strictEqual(yield* fake.releases(), 2, 'the worker stopping releases what its last work held')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a reap holds the machine awake for its length, gives it back when it fails, and leaves no wake reference behind', () =>
    Effect.gen(function* () {
      const fake = yield* fakeInhibitor()
      const keepAwake = yield* WorkerHold.make({ inhibitor: fake.service })
      const reaped = yield* WorkerHold.hold(
        keepAwake,
        WorkerHold.reapWork('worker-1'),
      )(
        Effect.gen(function* () {
          assert.strictEqual(yield* fake.holds(), 1, 'reaping a move keeps the machine awake while it runs')
          assert.deepStrictEqual(shown(yield* keepAwake.status), [
            { label: 'reaping what an old epoch left on this worker', operation: 'fleet.moveCleanup', subject: 'worker-1' },
          ])

          return 3
        }),
      )
      assert.strictEqual(reaped, 3, 'the hold never changes what the reap answers')
      assert.strictEqual(yield* fake.releases(), 1, 'the end of the reap gives the assertion back')
      assert.deepStrictEqual((yield* keepAwake.status).holders, [])

      // A reap that cannot read a record still gives the assertion back: the failure path is the one a crash reports.
      const failed = yield* Effect.exit(WorkerHold.hold(keepAwake, WorkerHold.reapWork('worker-1'))(Effect.fail('the cleanup ledger could not be read')))
      assert.strictEqual(failed._tag, 'Failure')
      assert.strictEqual(yield* fake.releases(), 2)
      assert.deepStrictEqual((yield* keepAwake.status).holders, [])

      // Two reaps at once join the one assertion, and the last handle releases it: no wake reference outlives the work.
      const held = yield* fake.holds()
      const leftStarted = yield* Deferred.make<void>()
      const leftRelease = yield* Deferred.make<void>()
      const rightStarted = yield* Deferred.make<void>()
      const rightRelease = yield* Deferred.make<void>()
      const left = yield* Effect.forkChild(
        WorkerHold.hold(keepAwake, WorkerHold.reapWork('worker-1'))(Effect.andThen(Deferred.succeed(leftStarted, undefined), Deferred.await(leftRelease))),
      )
      const right = yield* Effect.forkChild(
        WorkerHold.hold(keepAwake, WorkerHold.reapWork('worker-1'))(Effect.andThen(Deferred.succeed(rightStarted, undefined), Deferred.await(rightRelease))),
      )
      yield* Deferred.await(leftStarted)
      yield* Deferred.await(rightStarted)
      assert.strictEqual((yield* fake.holds()) - held, 1, 'the one assertion was never taken twice')
      yield* Deferred.succeed(leftRelease, undefined)
      yield* Fiber.join(left)
      assert.strictEqual(yield* fake.releases(), 2, 'the second reap still running keeps it')
      yield* Deferred.succeed(rightRelease, undefined)
      yield* Fiber.join(right)
      assert.strictEqual(yield* fake.releases(), 3)
      assert.deepStrictEqual((yield* keepAwake.status).holders, [])
      assert.strictEqual(yield* fake.holds(), yield* fake.releases(), 'every assertion taken was given back')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('holds the platform tool itself when no inhibitor is substituted: a worker boots no plugins', () =>
    Effect.gen(function* () {
      const host = yield* Host
      const keepAwake = yield* WorkerHold.make()
      const status = yield* keepAwake.status
      assert.isTrue(status.enabled, 'a worker holds by default: keeping the machine awake is not a token cost')
      assert.isFalse(status.inhibited, 'a worker that runs nothing holds nothing')
      const expected =
        host.platform === 'darwin' ? 'caffeinate' : host.platform === 'linux' ? 'systemd-inhibit' : host.platform === 'win32' ? 'powershell' : 'none'
      assert.strictEqual(status.inhibitor, expected, `${host.platform} holds its own tool`)
      assert.strictEqual(status.unavailable, expected === 'none' ? status.unavailable : null)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
