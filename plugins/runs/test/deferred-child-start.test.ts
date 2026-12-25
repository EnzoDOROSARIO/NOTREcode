import { assert, describe, it } from '@effect/vitest'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Option, Schema, Stream } from 'effect'
import { runKind } from '../src/authoring.ts'
import { runsChildren, runsGet, runsRecover, runsStart, runsWatch, RunStates } from '../src/index.ts'
import { RunScope } from '../src/run-scope.ts'
import { bootKernel, platform, scratch } from './fixtures.ts'

const Empty = Schema.Struct({})

/**
 * A parent parks on a child a fan-out starts beside it, and the child's kind completes at once. The fan-out starts the
 * child from its own fiber with `deferDrive`, so the child's row exists (and `runs.children` lists it) before the drive
 * is forked: G12 of plans/work/swarm.md, the gap a `swarm.start` used to paper over with a 2 s wait on `runs.get`.
 */
const fanout = definePlugin({
  id: 'fixture-deferred-fanout',
  version: '1.0.0',
  setup: Effect.succeed([
    ...runKind({
      kind: 'fixture.parks-on-child',
      description: 'Parks on the child `fixture-deferred-child`, then completes.',
      input: Empty,
      output: Empty,
      run: () =>
        Effect.gen(function* () {
          const scope = yield* RunScope
          yield* scope.awaitChild('fixture-deferred-child')

          return {}
        }),
    }),
    ...runKind({
      kind: 'fixture.deferred-child',
      description: 'Completes at once: the child a fan-out journals before it drives it.',
      input: Empty,
      output: Empty,
      run: () => Effect.succeed({}),
    }),
  ]),
})

describe('a fan-out journaling a child before driving it', () => {
  it.live(
    'lists the child in runs.children in the same breath as the start, while the run waits to be driven',
    () =>
      Effect.gen(function* () {
        const { db } = yield* scratch
        const kernel = yield* bootKernel({ db, plugins: [fanout] })
        const parent = yield* kernel.invoke(runsStart, { kind: 'fixture.parks-on-child', input: {}, runId: 'fixture-deferred-parent' })
        assert.strictEqual(parent.state, 'waiting', 'the parent parks on the child before the child exists')

        const journaled = yield* kernel.invoke(runsStart, {
          kind: 'fixture.deferred-child',
          input: {},
          runId: 'fixture-deferred-child',
          parentRunId: 'fixture-deferred-parent',
          deferDrive: true,
        })
        assert.strictEqual(journaled.state, 'queued', 'the row is journaled and answered before any drive')

        // The read a fan-out makes right after its start: the row is there, no wait and no retry loop.
        const listed = yield* kernel.invoke(runsChildren, { runId: 'fixture-deferred-parent' })
        assert.deepStrictEqual(
          listed.map(child => child.runId),
          ['fixture-deferred-child'],
          'runs.children lists the journaled child',
        )
        assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'fixture-deferred-child' })).state, 'queued')

        // Starting the same id again drives the journaled row: the caller forks only the work.
        const driven = yield* kernel.invoke(runsStart, { kind: 'fixture.deferred-child', input: {}, runId: 'fixture-deferred-child' })
        assert.strictEqual(driven.state, 'completed')
        const settled = yield* kernel.stream(runsWatch, { runId: 'fixture-deferred-parent' }).pipe(
          Stream.filter(event => event.event._tag === 'Lifecycle' && RunStates.isTerminal(event.event.state)),
          Stream.runHead,
          Effect.timeout('10 seconds'),
        )
        assert.isTrue(Option.isSome(settled), 'the child’s drive wakes the parent that waited for it')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  )

  it.live('a recovery pass leaves a run this process is about to drive to its starter, and takes one an earlier process left', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const start = { kind: 'fixture.deferred-child', input: {} }
      yield* Effect.scoped(
        Effect.flatMap(bootKernel({ db, plugins: [fanout] }), earlier => earlier.invoke(runsStart, { ...start, runId: 'left-behind', deferDrive: true })),
      )
      const kernel = yield* bootKernel({ db, plugins: [fanout] })
      yield* kernel.invoke(runsStart, { ...start, runId: 'about-to-start', deferDrive: true })
      yield* kernel.invoke(runsRecover, {})
      assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'left-behind' })).state, 'completed', 'its process is gone, so nobody else drives it')
      assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'about-to-start' })).state, 'queued', 'its starter drives it')
      assert.strictEqual((yield* kernel.invoke(runsStart, { ...start, runId: 'about-to-start' })).state, 'completed')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
