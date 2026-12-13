import { assert, describe, it } from '@effect/vitest'
import { invoke, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Fiber, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { activity, awaitApproval, runChild, runKind } from '../src/authoring.ts'
import { runsGet, runsKinds, runsReject, runsRetry, runsStart, runsTimeline, runsWatch } from '../src/index.ts'
import { fileLines, fixtureAppend, platform, restart, scratch } from './fixtures.ts'
import { RunStates } from '../src/contracts.ts'

const AppendResult = Schema.Struct({ idempotencyKey: Schema.String, outcome: Schema.Literals(['appended', 'reconciled']) })

const PathInput = Schema.Struct({ path: Schema.String })

const Empty = Schema.Struct({})

const append =
  (path: string, line: string) =>
  ({ idempotencyKey }: { readonly idempotencyKey: string }) =>
    invoke(fixtureAppend, { path, line, idempotencyKey })

/** Appends `a` (undoable), parks on an approval, then appends `b`. */
const slowBody = (input: typeof PathInput.Type) =>
  Effect.gen(function* () {
    yield* activity('step:a', append(input.path, 'a'), {
      output: AppendResult,
      compensate: (_, context) => invoke(fixtureAppend, { path: input.path, line: 'undo:a', idempotencyKey: context.idempotencyKey }),
    })
    yield* awaitApproval('go?')
    yield* activity('step:b', append(input.path, 'b'), { output: AppendResult })

    return {}
  })

/**
 * The run kinds of the timeout tests: a compensable body parked on an approval, one that hangs until released (the
 * `reached` Deferred says it is in flight), one with a kind default timeout, and a parent whose child hangs.
 */
const timeoutPlugin = (reached: Deferred.Deferred<void>) =>
  definePlugin({
    id: 'fixture-timeouts',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: 'fixture.slow-approval',
        description: 'Appends `a` (compensable), parks on an approval, then appends `b`; a failure stays retryable.',
        input: PathInput,
        output: Empty,
        run: slowBody,
      }),
      ...runKind({
        kind: 'fixture.defaulted',
        description: 'The same body, with a one-minute default timeout on the kind.',
        input: PathInput,
        output: Empty,
        timeout: '1 minute',
        run: slowBody,
      }),
      ...runKind({
        kind: 'fixture.hang',
        description: 'Hangs until its run is interrupted, then never appends `after`.',
        input: PathInput,
        output: Empty,
        run: input =>
          Effect.gen(function* () {
            yield* activity('hang', Effect.andThen(Deferred.succeed(reached, undefined), Effect.never), { output: Empty })
            yield* activity('after', append(input.path, 'after'), { output: AppendResult })

            return {}
          }),
      }),
      ...runKind({
        kind: 'fixture.hang-parent',
        description: 'Runs fixture.hang as a child.',
        input: PathInput,
        output: Empty,
        run: input =>
          Effect.gen(function* () {
            yield* runChild('fixture.hang', { path: input.path }, { input: PathInput, output: Empty })

            return {}
          }),
      }),
    ]),
  })

const linesOf = (file: string) => Effect.map(fileLines(file), lines => lines.map(line => line.split('\t')[1]))

/** Completes once the run reaches a final or failed state, read from the journal's own event feed. */
const settled = (kernel: KernelShape, runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(event => event.event._tag === 'Lifecycle' && RunStates.isTerminal(event.event.state)),
    Stream.runHead,
    Effect.andThen(kernel.invoke(runsGet, { runId })),
  )

/** Completes once the run's saga finished: its cancel is journaled before its compensations run. */
const compensated = (kernel: KernelShape, runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(event => event.event._tag === 'Compensation' && event.event.state === 'done'),
    Stream.runHead,
    Effect.andThen(kernel.invoke(runsGet, { runId })),
  )

describe('run timeouts', () => {
  it.effect('a parked run past its stored deadline is cancelled and its saga compensated', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const reached = yield* Deferred.make<void>()
      const plugins = [timeoutPlugin(reached)]
      const run = yield* restart({
        db,
        plugins,
        use: session =>
          Effect.gen(function* () {
            const parked = yield* session.kernel.invoke(runsStart, {
              kind: 'fixture.slow-approval',
              input: { path: file },
              runId: 't-1',
              timeoutMillis: 60_000,
            })
            assert.strictEqual(parked.state, 'waitingApproval')
            yield* TestClock.adjust('59 seconds')
            assert.strictEqual((yield* session.kernel.invoke(runsGet, { runId: 't-1' })).state, 'waitingApproval')
            yield* TestClock.adjust('1 second')
            return yield* compensated(session.kernel, 't-1')
          }),
      })
      assert.strictEqual(run.state, 'cancelled')
      assert.isTrue(run.reason?.startsWith('timed out:'), `reason was ${String(run.reason)}`)
      assert.deepStrictEqual(yield* linesOf(file), ['a', 'undo:a'])
    }).pipe(Effect.provide(platform)),
  )

  it.effect('a deadline stored before a restart still cancels the run in the next process', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const reached = yield* Deferred.make<void>()
      const plugins = [timeoutPlugin(reached)]
      const parked = yield* restart({
        db,
        plugins,
        use: session => session.kernel.invoke(runsStart, { kind: 'fixture.slow-approval', input: { path: file }, runId: 't-2', timeoutMillis: 30 * 60_000 }),
      })
      assert.strictEqual(parked.state, 'waitingApproval')

      const cancelled = yield* restart({
        db,
        plugins,
        use: session =>
          Effect.gen(function* () {
            yield* TestClock.adjust('30 minutes')
            return yield* compensated(session.kernel, 't-2')
          }),
      })
      assert.strictEqual(cancelled.state, 'cancelled')
      assert.isTrue(cancelled.reason?.startsWith('timed out:'), `reason was ${String(cancelled.reason)}`)
      assert.deepStrictEqual(yield* linesOf(file), ['a', 'undo:a'])
    }).pipe(Effect.provide(platform)),
  )

  it.effect('a running body past its deadline is interrupted and the run cancelled, journaled as the timer', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const reached = yield* Deferred.make<void>()
      const plugins = [timeoutPlugin(reached)]
      const run = yield* restart({
        db,
        plugins,
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(
              session.kernel.invoke(runsStart, { kind: 'fixture.hang', input: { path: file }, runId: 't-3', timeoutMillis: 10_000 }),
            )
            yield* Deferred.await(reached)
            yield* TestClock.adjust('10 seconds')
            const result = yield* Fiber.join(started)
            const run = yield* session.kernel.invoke(runsGet, { runId: 't-3' })
            const timeline = yield* session.kernel.invoke(runsTimeline, { runId: 't-3' })

            return { result, run, timeline, appended: session.appended(), lines: yield* linesOf(file) }
          }),
      })
      assert.strictEqual(run.result.state, 'cancelled')
      assert.strictEqual(run.run.state, 'cancelled')
      assert.isTrue(run.run.reason?.startsWith('timed out:'), `reason was ${String(run.run.reason)}`)
      assert.notInclude(run.lines, 'after', 'the body was interrupted before its next step')
      const cancel = run.timeline.entries.find(entry => entry.kind === 'signal' && entry.name === 'cancel')
      assert.isDefined(cancel, 'the timeout is journaled as a cancel signal')
      assert.include(cancel?.detail ?? '', 'runs:timer')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('a kind default timeout applies to its runs and an explicit timeoutMillis overrides it', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const reached = yield* Deferred.make<void>()
      const plugins = [timeoutPlugin(reached)]
      const observed = yield* restart({
        db,
        plugins,
        use: session =>
          Effect.gen(function* () {
            const kinds = yield* session.kernel.invoke(runsKinds, {})
            const byDefault = yield* session.kernel.invoke(runsStart, { kind: 'fixture.defaulted', input: { path: file }, runId: 't-4a' })
            const overridden = yield* session.kernel.invoke(runsStart, {
              kind: 'fixture.defaulted',
              input: { path: file },
              runId: 't-4b',
              timeoutMillis: 1000,
            })

            return { kinds, byDefault, overridden }
          }),
      })
      assert.strictEqual(observed.kinds.find(entry => entry.kind === 'fixture.defaulted')?.timeoutMillis, 60_000)
      assert.strictEqual(observed.byDefault.timeoutMillis, 60_000)
      assert.strictEqual(observed.overridden.timeoutMillis, 1000)
    }).pipe(Effect.provide(platform)),
  )

  it.effect('runs.retry re-arms the deadline instead of finding it expired', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const reached = yield* Deferred.make<void>()
      const plugins = [timeoutPlugin(reached)]
      const run = yield* restart({
        db,
        plugins,
        use: session =>
          Effect.gen(function* () {
            yield* session.kernel.invoke(runsStart, { kind: 'fixture.slow-approval', input: { path: file }, runId: 't-5', timeoutMillis: 60_000 })
            const rejected = yield* session.kernel.invoke(runsReject, { runId: 't-5', reason: 'not today' })
            assert.strictEqual(rejected.run.state, 'failed')
            yield* TestClock.adjust('2 minutes')
            assert.strictEqual((yield* session.kernel.invoke(runsGet, { runId: 't-5' })).state, 'failed')
            const retried = yield* session.kernel.invoke(runsRetry, { runId: 't-5' })
            assert.strictEqual(retried.state, 'waitingApproval')
            yield* TestClock.adjust('1 minute')
            return yield* settled(session.kernel, 't-5')
          }),
      })
      assert.strictEqual(run.state, 'cancelled')
      assert.isTrue(run.reason?.startsWith('timed out:'), `reason was ${String(run.reason)}`)
    }).pipe(Effect.provide(platform)),
  )

  it.effect('a parent timeout takes over the child its interrupted drive left running', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const reached = yield* Deferred.make<void>()
      const plugins = [timeoutPlugin(reached)]
      const run = yield* restart({
        db,
        plugins,
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(
              session.kernel.invoke(runsStart, { kind: 'fixture.hang-parent', input: { path: file }, runId: 't-6', timeoutMillis: 10_000 }),
            )
            yield* Deferred.await(reached)
            yield* TestClock.adjust('10 seconds')
            const result = yield* Fiber.join(started)
            const parent = yield* session.kernel.invoke(runsGet, { runId: 't-6' })
            const child = yield* session.kernel.invoke(runsGet, { runId: 't-6/child:1' })

            return { result, parent, child }
          }),
      })
      assert.strictEqual(run.result.state, 'cancelled')
      assert.strictEqual(run.parent.state, 'cancelled')
      assert.strictEqual(run.child.state, 'cancelled')
      assert.deepStrictEqual(yield* fileLines(file), [])
    }).pipe(Effect.provide(platform)),
  )
})
