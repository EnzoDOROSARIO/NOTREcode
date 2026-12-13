import { assert, describe, it } from '@effect/vitest'
import { Cause, Deferred, Effect, Queue, Schema, Sink, Stream } from 'effect'
import { AcpRpcError, makePeer } from '../src/json-rpc.ts'

/** One JSON-RPC line as the tests read it back. Decoded, not asserted cast: the wire form is what is under test. */
const Frame = Schema.Struct({
  jsonrpc: Schema.String,
  id: Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Json),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Int, message: Schema.String })),
})
type Frame = typeof Frame.Type

const decodeFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(Frame))

/** The first line the peer wrote, decoded; a test that expected a line and got none fails on the decode. */
const nextFrame = (output: Queue.Queue<string>) => Queue.take(output).pipe(Effect.flatMap(decodeFrame))

/** An in-memory stdio: bytes the test offers reach the peer, lines the peer writes are collected. */
const inMemoryStdio = Effect.gen(function* () {
  const input = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const output = yield* Queue.unbounded<string>()

  return {
    input,
    output,
    next: nextFrame(output),
    /** Writes one line as the client would. */
    write: (message: Frame) => Queue.offer(input, new TextEncoder().encode(`${JSON.stringify(message)}\n`)),
    writeRaw: (line: string) => Queue.offer(input, new TextEncoder().encode(`${line}\n`)),
  }
})

describe('acp json-rpc peer', () => {
  it.effect('answers a request with the same id', () =>
    Effect.gen(function* () {
      const stdio = yield* inMemoryStdio
      yield* makePeer({
        input: Stream.fromQueue(stdio.input),
        output: Sink.forEach((line: string) => Queue.offer(stdio.output, line)),
        requests: { ping: () => Effect.succeed({ pong: true }) },
        notifications: {},
      })
      yield* stdio.write({ jsonrpc: '2.0', id: 7, method: 'ping' })
      const frame = yield* stdio.next
      assert.strictEqual(frame.id, 7)
      assert.deepStrictEqual(frame.result, { pong: true })
    }).pipe(Effect.scoped),
  )

  it.effect('returns -32601 for an unknown method', () =>
    Effect.gen(function* () {
      const stdio = yield* inMemoryStdio
      yield* makePeer({
        input: Stream.fromQueue(stdio.input),
        output: Sink.forEach((line: string) => Queue.offer(stdio.output, line)),
        requests: {},
        notifications: {},
      })
      yield* stdio.write({ jsonrpc: '2.0', id: 1, method: 'session/unknown' })
      const frame = yield* stdio.next
      assert.strictEqual(frame.error?.code, -32601)
      assert.include(frame.error?.message, 'session/unknown')
    }).pipe(Effect.scoped),
  )

  it.effect('returns -32601 for a method named after an Object.prototype member, never calling it', () =>
    Effect.gen(function* () {
      const stdio = yield* inMemoryStdio
      yield* makePeer({
        input: Stream.fromQueue(stdio.input),
        output: Sink.forEach((line: string) => Queue.offer(stdio.output, line)),
        requests: {},
        notifications: {},
      })
      for (const [id, method] of [
        [1, '__proto__'],
        [2, 'toString'],
        [3, 'constructor'],
      ] as const) {
        yield* stdio.write({ jsonrpc: '2.0', id, method })
        const frame = yield* stdio.next
        assert.strictEqual(frame.id, id)
        assert.strictEqual(frame.error?.code, -32601, `${method} is not a method this peer serves`)
      }
    }).pipe(Effect.scoped),
  )

  it.effect('returns -32600 with id null for a garbage line', () =>
    Effect.gen(function* () {
      const stdio = yield* inMemoryStdio
      yield* makePeer({
        input: Stream.fromQueue(stdio.input),
        output: Sink.forEach((line: string) => Queue.offer(stdio.output, line)),
        requests: {},
        notifications: {},
      })
      yield* stdio.writeRaw('not json at all')
      const frame = yield* stdio.next
      assert.strictEqual(frame.id, null)
      assert.strictEqual(frame.error?.code, -32600)
    }).pipe(Effect.scoped),
  )

  it.effect('peer.request resolves when the client writes the matching response', () =>
    Effect.gen(function* () {
      const stdio = yield* inMemoryStdio
      const peer = yield* makePeer({
        input: Stream.fromQueue(stdio.input),
        output: Sink.forEach((line: string) => Queue.offer(stdio.output, line)),
        requests: {},
        notifications: {},
      })
      const answer = yield* Deferred.make<Schema.Json>()
      yield* peer.request('session/request_permission', { sessionId: 's1' }).pipe(
        Effect.flatMap(value => Deferred.succeed(answer, value)),
        Effect.forkScoped,
      )
      const asked = yield* stdio.next
      assert.strictEqual(asked.method, 'session/request_permission')
      // The request line is already on the wire, so answering it now needs no sleep.
      yield* stdio.write({ jsonrpc: '2.0', id: asked.id ?? null, result: { outcome: { outcome: 'selected', optionId: 'approve' } } })
      assert.deepStrictEqual(yield* Deferred.await(answer), { outcome: { outcome: 'selected', optionId: 'approve' } })
    }).pipe(Effect.scoped),
  )

  it.effect('a slow request does not block a notification sent after it', () =>
    Effect.gen(function* () {
      const stdio = yield* inMemoryStdio
      const release = yield* Deferred.make<void>()
      const notified = yield* Deferred.make<void>()
      yield* makePeer({
        input: Stream.fromQueue(stdio.input),
        output: Sink.forEach((line: string) => Queue.offer(stdio.output, line)),
        requests: {
          'session/prompt': () => Deferred.await(release).pipe(Effect.as({ stopReason: 'end_turn' })),
        },
        notifications: {
          'session/cancel': () => Deferred.succeed(notified, undefined).pipe(Effect.asVoid),
        },
      })
      yield* stdio.write({ jsonrpc: '2.0', id: 1, method: 'session/prompt', params: { sessionId: 's1' } })
      // The prompt handler is parked on `release`; a peer that awaited requests inline would never read the cancel.
      yield* stdio.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's1' } })
      yield* Deferred.await(notified)
      yield* Deferred.succeed(release, undefined)
      const frame = yield* stdio.next
      assert.deepStrictEqual(frame.result, { stopReason: 'end_turn' })
    }).pipe(Effect.scoped),
  )

  it.effect('a handler defect becomes -32603 instead of escaping the peer', () =>
    Effect.gen(function* () {
      const stdio = yield* inMemoryStdio
      yield* makePeer({
        input: Stream.fromQueue(stdio.input),
        output: Sink.forEach((line: string) => Queue.offer(stdio.output, line)),
        requests: { explode: () => Effect.die(new AcpRpcError({ code: -32603, message: 'boom' })) },
        notifications: {},
      })
      yield* stdio.write({ jsonrpc: '2.0', id: 3, method: 'explode' })
      const frame = yield* stdio.next
      assert.strictEqual(frame.id, 3)
      assert.strictEqual(frame.error?.code, -32603)
    }).pipe(Effect.scoped),
  )

  it.effect('done resolves when the input ends', () =>
    Effect.gen(function* () {
      const stdio = yield* inMemoryStdio
      const peer = yield* makePeer({
        input: Stream.fromQueue(stdio.input),
        output: Sink.forEach((line: string) => Queue.offer(stdio.output, line)),
        requests: {},
        notifications: {},
      })
      yield* Queue.end(stdio.input)
      yield* peer.done
      assert.isTrue(true)
    }).pipe(Effect.scoped),
  )
})
