import { assert, describe, it } from '@effect/vitest'
import { defineOperation } from '@notrecode/kernel/operation'
import { OperationFailed } from '@notrecode/kernel/errors'
import { Cause, Effect, Exit, Option, Schema, Stream } from 'effect'
import { VirtualTime } from '../src/clock.ts'
import type { ReplayRecord } from '../src/records.ts'
import { Drift, type ReplayConnectionError, replayConnection } from '../src/scheduler.ts'

/**
 * The strict half: a replay accepts exactly the calls the recording holds, in its order, and delivers the recorded
 * answers at the recorded positions. Slow tests do not exist here: every wait is a queue or a Deferred the test drives.
 */

const participant = { id: 'p-test', kind: 'human', name: 'tester' } as const

const listThreads = defineOperation({
  id: 'threads.list',
  kind: 'query',
  input: Schema.Struct({ limit: Schema.Number }),
  output: Schema.Struct({ threads: Schema.Array(Schema.String) }),
})

const watchThread = defineOperation({
  id: 'threads.watch',
  kind: 'stream',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.String,
})

const failing = defineOperation({
  id: 'threads.archive',
  kind: 'mutation',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.String,
  error: Schema.Struct({ reason: Schema.String }),
})

const watchCount = defineOperation({
  id: 'threads.watchCount',
  kind: 'stream',
  input: Schema.Struct({ since: Schema.NumberFromString }),
  output: Schema.NumberFromString,
})

const operations = [listThreads, watchThread, failing, watchCount]

const call = (seq: number, call: string, input: Schema.Json, operation = 'threads.list'): ReplayRecord => ({
  kind: 'call',
  seq,
  offsetNanos: seq,
  source: 'ui',
  call,
  operation,
  input,
})

const result = (seq: number, call: string, output: Schema.Json): ReplayRecord => ({ kind: 'result', seq, offsetNanos: seq, source: 'operation', call, output })
const item = (seq: number, call: string, value: string): ReplayRecord => ({ kind: 'item', seq, offsetNanos: seq, source: 'operation', call, item: value })
const end = (seq: number, call: string): ReplayRecord => ({ kind: 'end', seq, offsetNanos: seq, source: 'operation', call, reason: 'completed' })

const connect = (records: ReadonlyArray<ReplayRecord>) => replayConnection({ records, participant, operations })

const divergenceOf = (effect: Effect.Effect<unknown, ReplayConnectionError>) => Effect.flip(effect)

describe('the offline connection answers from the recording', () => {
  it.effect('returns the recorded output of a unary call', () =>
    Effect.gen(function* () {
      const replay = yield* connect([call(0, 'call:0', { limit: 5 }), result(1, 'call:0', { threads: ['a'] })])
      const output = yield* replay.connection.invoke(listThreads, { limit: 5 })
      assert.deepStrictEqual(output, { threads: ['a'] })
    }),
  )

  it.effect('delivers stream items in recorded order and stops at the recorded end', () =>
    Effect.gen(function* () {
      const replay = yield* connect([
        call(0, 'call:0', { id: 't1' }, 'threads.watch'),
        item(1, 'call:0', 'first'),
        item(2, 'call:0', 'second'),
        end(3, 'call:0'),
      ])
      const items = yield* replay.connection.stream(watchThread, { id: 't1' }).pipe(Stream.runCollect)
      assert.deepStrictEqual([...items], ['first', 'second'])
    }),
  )

  it.effect('uses the wire representation for typed streaming input and decodes recorded items', () =>
    Effect.gen(function* () {
      const records = [call(0, 'call:0', { since: '5' }, 'threads.watchCount'), item(1, 'call:0', '7'), end(2, 'call:0')]
      const replay = yield* connect(records)
      const values = yield* replay.connection.stream(watchCount, { since: 5 }).pipe(Stream.runCollect)
      assert.deepStrictEqual([...values], [7])
      yield* replay.seekToStart
      const encoded = yield* replay.connection.streamEncoded(watchCount.id, { since: '5' }).pipe(Stream.runCollect)
      assert.deepStrictEqual([...encoded], ['7'])
    }),
  )

  it.effect('keeps two identical concurrent calls apart by their recorded call ids and interleaving', () =>
    Effect.gen(function* () {
      const replay = yield* connect([
        call(0, 'call:0', { id: 't1' }, 'threads.watch'),
        call(1, 'call:1', { id: 't1' }, 'threads.watch'),
        item(2, 'call:1', 'from-second'),
        item(3, 'call:0', 'from-first'),
        end(4, 'call:0'),
        item(5, 'call:1', 'from-second-again'),
        end(6, 'call:1'),
      ])
      const first = yield* replay.connection.stream(watchThread, { id: 't1' }).pipe(Stream.runCollect)
      const second = yield* replay.connection.stream(watchThread, { id: 't1' }).pipe(Stream.runCollect)
      assert.deepStrictEqual([...first], ['from-first'])
      assert.deepStrictEqual([...second], ['from-second', 'from-second-again'])
    }),
  )

  it.effect('replays a recorded wire error as the same failure', () =>
    Effect.gen(function* () {
      const replay = yield* connect([
        call(0, 'call:0', { id: 't1' }, 'threads.archive'),
        {
          kind: 'fail',
          seq: 1,
          offsetNanos: 1,
          source: 'operation',
          call: 'call:0',
          error: { _tag: 'OperationFailed', operationId: 'threads.archive', error: { reason: 'archived' } },
        },
      ])
      const exit = yield* Effect.exit(replay.connection.invoke(failing, { id: 't1' }))
      assert.isTrue(Exit.isFailure(exit))
      const error = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : Option.none()
      const caught: unknown = Option.getOrNull(error)
      assert.isTrue(caught instanceof OperationFailed)
      const failed = caught instanceof OperationFailed ? caught : undefined
      // The operation's own error travels inside the wire error, exactly as a transport encodes it.
      assert.deepStrictEqual(failed?._tag === 'OperationFailed' ? failed.error : undefined, {
        _tag: 'OperationFailed',
        operationId: 'threads.archive',
        error: { reason: 'archived' },
      })
    }),
  )
})

describe('the offline connection refuses what the recording does not hold', () => {
  it.effect('stops on a different operation, naming the seq and the field path', () =>
    Effect.gen(function* () {
      const replay = yield* connect([call(0, 'call:0', { limit: 5 }), result(1, 'call:0', { threads: [] })])
      const error = yield* divergenceOf(replay.connection.invokeEncoded('threads.watch', { id: 't1' }))
      assert.strictEqual(error._tag, 'ReplayDivergence')
      assert.strictEqual(error._tag === 'ReplayDivergence' ? error.kind : 'other', 'mismatch')
      assert.strictEqual(error._tag === 'ReplayDivergence' ? error.seq : undefined, 0)
      assert.strictEqual(error._tag === 'ReplayDivergence' ? error.path : undefined, 'operation')
    }),
  )

  it.effect('stops on a different input, naming the field that differs and never its value', () =>
    Effect.gen(function* () {
      const replay = yield* connect([call(0, 'call:0', { limit: 5 }), result(1, 'call:0', { threads: [] })])
      const error = yield* divergenceOf(replay.connection.invokeEncoded('threads.list', { limit: 99 }))
      assert.strictEqual(error._tag === 'ReplayDivergence' ? error.path : undefined, 'input.limit')
      assert.notInclude(JSON.stringify(error), '99')
    }),
  )

  it.effect('stops on a boundary where the recorded answer should be, instead of skipping it', () =>
    Effect.gen(function* () {
      const replay = yield* connect([call(0, 'call:0', { limit: 5 }), { kind: 'render', seq: 1, offsetNanos: 1, source: 'scheduler', frame: 1 }])
      const error = yield* divergenceOf(replay.connection.invokeEncoded('threads.list', { limit: 5 }))
      assert.strictEqual(error._tag === 'ReplayDivergence' ? error.kind : undefined, 'extra')
      assert.strictEqual(error._tag === 'ReplayDivergence' ? error.seq : undefined, 1)
    }),
  )

  it.effect('stops at the end of the recording instead of calling a live kernel', () =>
    Effect.gen(function* () {
      const replay = yield* connect([])
      const error = yield* divergenceOf(replay.connection.invokeEncoded('threads.list', { limit: 5 }))
      assert.strictEqual(error._tag === 'ReplayDivergence' ? error.kind : undefined, 'exhausted')
    }),
  )

  it.effect('never imports an operation the archive never recorded: an unknown one names the drift', () =>
    Effect.gen(function* () {
      const replay = yield* connect([call(0, 'call:0', {}, 'plugins.secret')])
      const error = yield* divergenceOf(replay.connection.invokeEncoded('plugins.secret', {}))
      assert.strictEqual(error._tag === 'ReplayDivergence' ? error.kind : undefined, 'unexpected')
    }),
  )

  it.effect('a seek to the start replays the same transcript again', () =>
    Effect.gen(function* () {
      const replay = yield* connect([call(0, 'call:0', { limit: 5 }), result(1, 'call:0', { threads: ['a'] })])
      yield* replay.connection.invoke(listThreads, { limit: 5 })
      const after = yield* Effect.flip(replay.connection.invoke(listThreads, { limit: 5 }))
      assert.strictEqual(after._tag, 'ReplayDivergence')
      yield* replay.seekToStart
      const again = yield* replay.connection.invoke(listThreads, { limit: 5 })
      assert.deepStrictEqual(again, { threads: ['a'] })
      assert.strictEqual((yield* replay.expectation.delivered).length, 2)
    }),
  )
})

describe('the divergence names shapes, never payloads', () => {
  it('shapeOf names a JSON shape without printing its contents', () => {
    assert.strictEqual(Drift.shapeOf({ secret: 'sk-live-MARKER' }), 'object')
    assert.strictEqual(Drift.shapeOf(['sk-live-MARKER']), 'array(1)')
    assert.strictEqual(Drift.shapeOf('sk-live-MARKER'), 'string')
  })
})

describe('the virtual clock', () => {
  it.effect('reads wall and monotonic time from the virtual offset, not the machine', () =>
    Effect.gen(function* () {
      const clock = yield* VirtualTime.clock({ wallOriginMillis: 1_760_000_000_000, monotonicOriginNanos: 5_000 })
      // `advanceTo` takes nanoseconds of offset: 2 ms past the origin.
      yield* clock.advanceTo(2_000_000)
      assert.strictEqual(clock.clock.currentTimeMillisUnsafe(), 1_760_000_000_002)
      assert.strictEqual(clock.clock.monotonicTimeNanosUnsafe(), 2_005_000n)
    }),
  )

  it.effect('refuses a backward offset, so the archive order is the replay order', () =>
    Effect.gen(function* () {
      const clock = yield* VirtualTime.clock({ wallOriginMillis: 0, monotonicOriginNanos: 0 })
      yield* clock.advanceTo(10)
      const error = yield* Effect.flip(clock.advanceTo(5))
      assert.strictEqual(error._tag, 'ReplayOutOfOrder')
    }),
  )

  it.effect('keeps a tie in seq order: the same offset twice is not out of order', () =>
    Effect.gen(function* () {
      const clock = yield* VirtualTime.clock({ wallOriginMillis: 0, monotonicOriginNanos: 0 })
      yield* clock.advanceTo(10)
      yield* clock.advanceTo(10)
      assert.strictEqual(yield* clock.nowNanos, 10n)
    }),
  )
})
