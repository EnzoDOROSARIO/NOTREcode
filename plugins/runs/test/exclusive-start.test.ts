import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Fiber, Schema } from 'effect'
import { awaitEvent, RunScope, runKind } from '../src/authoring.ts'
import { runsBody } from '../src/contracts.ts'
import { runsFence, runsGet, runsKinds, runsLease, runsSignal, runsStart } from '../src/index.ts'
import { bootKernel, platform, scratch } from './fixtures.ts'

/**
 * A consumer that runs one pass at a time per key (a tracker sync per binding: plans/work/workstream-backends.md S17)
 * starts each pass under a fresh run id and an `exclusiveKey`: while a pass with that key is being driven, a second start
 * answers it instead of starting another; a pass that settles or parks frees the key. `runs.lease` reads the epoch a
 * drive holds and `runs.fence` checks it atomically, so a superseded drive's write is refused.
 */

const Output = Schema.Struct({ ok: Schema.Boolean })
const parkedKind = 'fixture.sync-parked'
const twoStepKind = 'fixture.sync-two-steps'
const heldKind = 'fixture.sync-held'
const selfFenceKind = 'fixture.sync-self-fence'

const kinds = (held: { readonly reached: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }) =>
  definePlugin({
    id: 'fixture-exclusive-start',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: parkedKind,
        description: 'Parks until told to finish.',
        input: Schema.Struct({}),
        output: Output,
        startOperation: null,
        run: () => Effect.as(awaitEvent('finish'), { ok: true }),
      }),
      ...runKind({
        kind: twoStepKind,
        description: 'Parks twice, so a signal re-drives it under a new claim.',
        input: Schema.Struct({}),
        output: Output,
        startOperation: null,
        run: () => Effect.as(Effect.andThen(awaitEvent('first'), awaitEvent('second')), { ok: true }),
      }),
      ...runKind({
        kind: selfFenceKind,
        description: 'Fences on its own drive epoch, as a sync pass does before writing its tables.',
        input: Schema.Struct({}),
        output: Schema.Struct({ epoch: Schema.Int, held: Schema.Boolean }),
        startOperation: null,
        run: () =>
          Effect.gen(function* () {
            const scope = yield* RunScope
            const kernel = yield* Kernel
            const fence = yield* Effect.orDie(kernel.invoke(runsFence, { runId: scope.runId, epoch: scope.epoch }))

            return { epoch: scope.epoch, held: fence.held }
          }),
      }),
      ...runKind({
        kind: heldKind,
        description: 'Stays running until the test releases it.',
        input: Schema.Struct({}),
        output: Output,
        startOperation: null,
        run: () => Effect.as(Effect.andThen(Deferred.succeed(held.reached, undefined), Deferred.await(held.release)), { ok: true }),
      }),
    ]),
  })

const session = <A, E>(
  use: (kernel: KernelShape, held: { readonly reached: Effect.Effect<void>; readonly release: Effect.Effect<boolean> }) => Effect.Effect<A, E, never>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const dirs = yield* scratch
      const reached = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const kernel = yield* bootKernel({ db: dirs.db, plugins: [kinds({ reached, release })] })
      return yield* use(kernel, { reached: Deferred.await(reached), release: Deferred.succeed(release, undefined) })
    }),
  ).pipe(Effect.provide(platform))

const start = (kernel: KernelShape, kind: string, runId: string, exclusiveKey: string) => kernel.invoke(runsStart, { kind, input: {}, runId, exclusiveKey })

describe('runs.start with an exclusive key', () => {
  it.live('a second pass while one is driven answers it; once it settles, a new pass starts; another key is independent', () =>
    session((kernel, held) =>
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(start(kernel, heldKind, 'pass-1', 'sync:linear:ENG'))
        yield* held.reached
        const second = yield* start(kernel, heldKind, 'pass-2', 'sync:linear:ENG')
        assert.strictEqual(second.runId, 'pass-1', 'the driven pass answers, no second pass starts')
        const other = yield* start(kernel, parkedKind, 'pass-4', 'sync:github:acme')
        assert.strictEqual(other.runId, 'pass-4', 'another key is independent')
        yield* held.release
        assert.strictEqual((yield* Fiber.join(first)).state, 'completed')
        const third = yield* start(kernel, parkedKind, 'pass-3', 'sync:linear:ENG')
        assert.strictEqual(third.runId, 'pass-3', 'a settled pass frees the key')
      }),
    ),
  )

  it.effect('a parked pass frees its key, so one waiting run never blocks the binding', () =>
    session(kernel =>
      Effect.gen(function* () {
        const parked = yield* start(kernel, parkedKind, 'pass-1', 'sync:linear:ENG')
        assert.strictEqual(parked.state, 'waiting')
        const next = yield* start(kernel, parkedKind, 'pass-2', 'sync:linear:ENG')
        assert.strictEqual(next.runId, 'pass-2')
      }),
    ),
  )

  it.effect('a start that asked for no drive answers a pass still queued and leaves it to its own starter', () =>
    session(kernel =>
      Effect.gen(function* () {
        const deferred = (runId: string) => kernel.invoke(runsStart, { kind: parkedKind, input: {}, runId, exclusiveKey: 'turn:thread', deferDrive: true })
        assert.strictEqual((yield* deferred('pass-1')).state, 'queued')
        const second = yield* deferred('pass-2')
        assert.deepInclude(second, { runId: 'pass-1', state: 'queued' }, 'the queued pass answers, and nobody drove it')
        assert.strictEqual((yield* kernel.invoke(runsStart, { kind: parkedKind, input: {}, runId: 'pass-1' })).state, 'waiting', 'its starter drives it')
      }),
    ),
  )

  it.live('a queued run another process takes between a caller reading it and claiming it is driven once', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const drives: Array<string> = []
      const reached = { starter: yield* Deferred.make<void>(), late: yield* Deferred.make<void>() }
      const release = yield* Deferred.make<void>()
      const counted = (by: 'starter' | 'late') =>
        definePlugin({
          id: 'fixture-counted',
          version: '1.0.0',
          setup: Effect.succeed(
            runKind({
              kind: 'fixture.counted',
              description: 'Records the process that drives it, then waits for the test.',
              input: Schema.Struct({}),
              output: Output,
              startOperation: null,
              repinOnDrift: true,
              run: () =>
                Effect.gen(function* () {
                  drives.push(by)
                  yield* Deferred.succeed(reached[by], undefined)
                  yield* Deferred.await(release)

                  return { ok: true }
                }),
            }),
          ),
        })
      // The run depends on a plugin the late caller lacks, so that one asks for the kinds between its read and its claim.
      const extra = definePlugin({
        id: 'fixture-extra',
        version: '1.0.0',
        setup: Effect.succeed([contribute(runsBody).around({ name: 'extra', wrap: next => input => next(input) })]),
      })
      const pass = { kind: 'fixture.counted', input: {}, runId: 'pass-1' }
      const starter = yield* bootKernel({ db: dirs.db, plugins: [counted('starter'), extra] })
      yield* starter.invoke(runsStart, { ...pass, deferDrive: true })
      const scope = yield* Effect.scope
      const asks: Array<Fiber.Fiber<unknown, unknown> | undefined> = []
      const between = definePlugin({
        id: 'fixture-between',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(runsKinds).around({
            name: 'between',
            wrap: next => input =>
              Effect.gen(function* () {
                // The first ask is `runs.start` checking the kind, before it reads the run.
                asks.push(asks.length === 1 ? yield* Effect.forkIn(starter.invoke(runsStart, pass), scope) : undefined)
                if (asks.length === 2) yield* Deferred.await(reached.starter)

                return yield* next(input)
              }),
          }),
        ]),
      })
      const late = yield* bootKernel({ db: dirs.db, plugins: [counted('late'), between] })
      const answer = yield* Effect.forkChild(late.invoke(runsStart, pass))
      yield* Effect.raceFirst(Fiber.await(answer), Deferred.await(reached.late))
      assert.deepStrictEqual(drives, ['starter'])
      assert.strictEqual((yield* Fiber.join(answer)).state, 'running', 'the late caller is answered with the run the other drives')
      assert.isDefined(asks[1], 'the starter took the run after the late caller read it')
      yield* Deferred.succeed(release, undefined)
      if (asks[1] !== undefined) yield* Fiber.join(asks[1])
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('a parked pass woken while a newer pass is driven yields to it: cancelled as superseded, never a journal error', () =>
    session((kernel, held) =>
      Effect.gen(function* () {
        yield* start(kernel, parkedKind, 'pass-1', 'sync:linear:ENG')
        const newer = yield* Effect.forkChild(start(kernel, heldKind, 'pass-2', 'sync:linear:ENG'))
        yield* held.reached
        yield* kernel.invoke(runsSignal, { runId: 'pass-1', event: 'finish' })
        const old = yield* kernel.invoke(runsGet, { runId: 'pass-1' })
        assert.strictEqual(old.state, 'cancelled')
        assert.match(old.reason ?? '', /superseded by pass-2/u)
        yield* held.release
        assert.strictEqual((yield* Fiber.join(newer)).state, 'completed')
      }),
    ),
  )
})

describe('runs.lease and runs.fence', () => {
  it.live('two writers race on a driven run: only the one holding the current claim wins; a parked run fences nothing', () =>
    session((kernel, held) =>
      Effect.gen(function* () {
        yield* kernel.invoke(runsStart, { kind: twoStepKind, input: {}, runId: 'parked' })
        const parked = yield* kernel.invoke(runsLease, { runId: 'parked' })
        assert.isFalse((yield* kernel.invoke(runsFence, { runId: 'parked', epoch: parked.epoch })).held, 'a parked run is driven by nobody')
        const driven = yield* Effect.forkChild(kernel.invoke(runsStart, { kind: heldKind, input: {}, runId: 'pass-1' }))
        yield* held.reached
        const current = yield* kernel.invoke(runsLease, { runId: 'pass-1' })
        assert.strictEqual(current.state, 'running')
        const [stale, fresh] = yield* Effect.all(
          [kernel.invoke(runsFence, { runId: 'pass-1', epoch: current.epoch - 1 }), kernel.invoke(runsFence, { runId: 'pass-1', epoch: current.epoch })],
          { concurrency: 'unbounded' },
        )
        assert.deepStrictEqual([stale.held, fresh.held], [false, true])
        yield* held.release
        yield* Fiber.join(driven)
      }),
    ),
  )

  it.effect('a body fences on its own drive epoch; once the run settled, the same epoch no longer holds', () =>
    session(kernel =>
      Effect.gen(function* () {
        const done = yield* kernel.invoke(runsStart, { kind: selfFenceKind, input: {}, runId: 'pass-1' })
        const output = Schema.decodeUnknownSync(Schema.Struct({ epoch: Schema.Int, held: Schema.Boolean }))(
          (yield* kernel.invoke(runsGet, { runId: 'pass-1' })).output,
        )
        assert.strictEqual(done.state, 'completed')
        assert.isTrue(output.held, 'the drive held its own claim while it ran')
        assert.isFalse((yield* kernel.invoke(runsFence, { runId: 'pass-1', epoch: output.epoch })).held, 'a settled run fences nothing')
      }),
    ),
  )
})
