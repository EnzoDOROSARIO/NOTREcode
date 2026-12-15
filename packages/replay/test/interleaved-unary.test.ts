import { assert, describe, it } from '@effect/vitest'
import { defineOperation } from '@notrecode/kernel/operation'
import { Effect, Schema, Stream } from 'effect'
import type { ReplayRecord } from '../src/records.ts'
import { replayConnection } from '../src/scheduler.ts'

/**
 * A recording holds one order: a stream's deliveries sit between a unary call and its answer whenever the UI listened to
 * one stream while the answer was in flight. A unary call steps over the deliveries of the streams around it, and over
 * nothing else: another call's answer, a call record or a boundary still stops it with the seq it diverged at.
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

const operations = [listThreads, watchThread]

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
const end = (seq: number, call: string): ReplayRecord => ({ kind: 'end', seq, offsetNanos: seq, source: 'operation', call, reason: 'completed' })
const cancel = (seq: number, call: string): ReplayRecord => ({ kind: 'cancel', seq, offsetNanos: seq, source: 'operation', call })

const connect = (records: ReadonlyArray<ReplayRecord>) => replayConnection({ records, participant, operations })

describe('a unary call and a stream interleaved', () => {
  it.effect('a unary result recorded after a stream end still answers the unary call', () =>
    Effect.gen(function* () {
      const replay = yield* connect([
        call(0, 'call:0', { id: 't1' }, 'threads.watch'),
        call(1, 'call:1', { limit: 5 }),
        end(2, 'call:0'),
        result(3, 'call:1', { threads: ['a'] }),
      ])
      const items = yield* replay.connection.stream(watchThread, { id: 't1' }).pipe(Stream.runCollect)
      assert.deepStrictEqual([...items], [])
      const output = yield* replay.connection.invoke(listThreads, { limit: 5 })
      assert.deepStrictEqual(output, { threads: ['a'] })
    }),
  )
})

describe('a stream delivery is the only thing a unary answer steps over', () => {
  it.effect('a recorded cancel steps over too', () =>
    Effect.gen(function* () {
      const replay = yield* connect([
        call(0, 'call:0', { id: 't1' }, 'threads.watch'),
        call(1, 'call:1', { limit: 5 }),
        cancel(2, 'call:0'),
        result(3, 'call:1', { threads: ['a'] }),
      ])
      const items = yield* replay.connection.stream(watchThread, { id: 't1' }).pipe(Stream.runCollect)
      assert.deepStrictEqual([...items], [])
      const output = yield* replay.connection.invoke(listThreads, { limit: 5 })
      assert.deepStrictEqual(output, { threads: ['a'] })
    }),
  )

  it.effect('a result recorded for another call still diverges', () =>
    Effect.gen(function* () {
      const replay = yield* connect([
        call(0, 'call:0', { id: 't1' }, 'threads.watch'),
        call(1, 'call:1', { limit: 5 }),
        end(2, 'call:0'),
        result(3, 'call:9', { threads: ['a'] }),
      ])
      yield* replay.connection.stream(watchThread, { id: 't1' }).pipe(Stream.runCollect)
      const error = yield* Effect.flip(replay.connection.invoke(listThreads, { limit: 5 }))
      assert.strictEqual(error._tag === 'ReplayDivergence' ? error.kind : undefined, 'mismatch')
      assert.strictEqual(error._tag === 'ReplayDivergence' ? error.path : undefined, 'call')
      assert.strictEqual(error._tag === 'ReplayDivergence' ? error.seq : undefined, 3)
    }),
  )
})
