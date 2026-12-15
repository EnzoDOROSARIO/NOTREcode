import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Effect, Fiber, Layer, Schema, Stream } from 'effect'
import { activity, runKind, RunScope } from '../src/authoring.ts'
import { runsCancel, runsGet, runsPlugin, runsStart, runsWatch } from '../src/index.ts'
import { makeJournal } from '../src/journal.ts'
import { platform, scratch, type Services } from './fixtures.ts'

const Empty = Schema.Struct({})

const stoppablePlugin = () =>
  definePlugin({
    id: 'fixture-stoppable',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: 'fixture.stoppable',
        description: 'Holds an activity on stopRequested until a cancel is recorded, then runs another.',
        input: Schema.Struct({}),
        output: Empty,
        run: () =>
          Effect.gen(function* () {
            yield* activity('hold', () => Effect.flatMap(RunScope, scope => scope.stopRequested).pipe(Effect.as({})), {
              output: Empty,
            })
            yield* activity('after', () => Effect.succeed({}), { output: Empty })

            return {}
          }),
      }),
    ]),
  })

const server = (db: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(SqlitePlatform.node({ filename: db }))
    const plugins: ReadonlyArray<Plugin<Services>> = [runsPlugin({ pollInterval: '20 millis' }), stoppablePlugin()]
    const kernel = yield* makeKernel(plugins).pipe(Effect.provideContext(context))
    const journal = yield* makeJournal({ onEvent: Effect.void }).pipe(Effect.provideContext(context))

    return { kernel, journal }
  })

const holdStarted = (kernel: KernelShape, runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(entry => entry.event._tag === 'Activity' && entry.event.name === 'hold' && entry.event.status === 'started'),
    Stream.runHead,
    Effect.asVoid,
  )

describe('stopRequested', () => {
  it.effect('a cancel recorded by another process cuts an activity that watches it, with no wake published', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const { kernel, journal } = yield* server(db)
      const drive = yield* Effect.forkChild(kernel.invoke(runsStart, { kind: 'fixture.stoppable', input: {}, runId: 'stoppable-other' }))
      yield* holdStarted(kernel, 'stoppable-other')
      assert.isTrue(
        yield* journal.recordSignal({
          runId: 'stoppable-other',
          signalId: 'cancel',
          kind: 'cancel',
          payload: { key: null, by: 'alice', as: 'person', reason: 'user stopped it' },
        }),
      )
      const final = yield* Fiber.join(drive)
      assert.strictEqual(final.state, 'cancelled')
      assert.strictEqual(final.reason, 'user stopped it')
      assert.deepStrictEqual(
        (yield* kernel.invoke(runsGet, { runId: 'stoppable-other' })).activities.map(entry => entry.name),
        ['hold'],
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('runs.cancel cuts an activity that watches stopRequested at once', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const { kernel } = yield* server(db)
      const drive = yield* Effect.forkChild(kernel.invoke(runsStart, { kind: 'fixture.stoppable', input: {}, runId: 'stoppable-cancel' }))
      yield* holdStarted(kernel, 'stoppable-cancel')
      const cancelled = yield* kernel.invoke(runsCancel, { runId: 'stoppable-cancel', reason: 'user stopped it' }).pipe(withInvocation(human('alice')))
      assert.isTrue(cancelled.recorded)
      const final = yield* Fiber.join(drive)
      assert.strictEqual(final.state, 'cancelled')
      assert.strictEqual(final.reason, 'user stopped it')
      assert.deepStrictEqual(final.stoppedBy, { id: 'alice', as: 'person' })
      assert.deepStrictEqual(
        (yield* kernel.invoke(runsGet, { runId: 'stoppable-cancel' })).activities.map(entry => entry.name),
        ['hold'],
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
