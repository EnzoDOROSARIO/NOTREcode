import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { messagesSend, threadsGet } from '@notrecode/threads/contracts'
import { threadsPlugin } from '@notrecode/threads'
import { Cause, Effect, Queue, Schema, Sink, Stdio, Stream } from 'effect'
import { serveStdio } from '../src/index.ts'
import { acpMethods, SessionUpdate } from '../src/schema.ts'

/**
 * A real directory: `threads.create` claims an absolute project on the machine recording it, so the harness needs a
 * directory that exists here, and one outside it, for the containment check to have both cases.
 */
const project = process.cwd()
const elsewhere = '/notrecode-acp-test-outside-the-project'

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
const SessionUpdateNotification = Schema.Struct({ sessionId: Schema.String, update: SessionUpdate })

const decodeUpdate = Schema.decodeUnknownEffect(SessionUpdateNotification)

const InitializeReply = Schema.Struct({
  protocolVersion: Schema.Int,
  agentCapabilities: Schema.Struct({
    loadSession: Schema.optionalKey(Schema.Boolean),
    sessionCapabilities: Schema.optionalKey(Schema.Json),
  }),
})

const SessionReply = Schema.Struct({ sessionId: Schema.String })
const SessionListReply = Schema.Struct({
  sessions: Schema.Array(Schema.Struct({ sessionId: Schema.String, cwd: Schema.String, title: Schema.NullOr(Schema.String) })),
})

interface Harness {
  readonly kernel: KernelShape
  /** Sends one ACP request and collects the `session/update` notifications that arrive before its response. */
  readonly call: (
    method: string,
    params: Schema.Json,
  ) => Effect.Effect<{ readonly frame: Frame; readonly updates: ReadonlyArray<SessionUpdate> }, Schema.SchemaError>
}

/** The real `serveStdio` driven through an in-memory `Stdio`, over an in-memory kernel: no process, no model. */
const harness = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([threadsPlugin, runsPlugin()])
  const input = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const output = yield* Queue.unbounded<string>()
  const stdio = Stdio.layerTest({
    stdin: Stream.fromQueue(input),
    stdout: () => Sink.forEach((chunk: string | Uint8Array) => Queue.offer(output, typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk))),
  })
  yield* serveStdio({ kernel, project }).pipe(Effect.provide(stdio), Effect.forkScoped)

  const write = (message: Frame) => Queue.offer(input, new TextEncoder().encode(`${JSON.stringify(message)}\n`))
  let nextId = 1

  const call = (method: string, params: Schema.Json) =>
    Effect.gen(function* () {
      const id = nextId++
      yield* write({ jsonrpc: '2.0', id, method, params })
      const updates: Array<SessionUpdate> = []
      // Reads until this request's response, keeping the updates that arrive before it: order is part of the protocol.
      while (true) {
        const frame = yield* Queue.take(output).pipe(Effect.flatMap(decodeFrame))
        if (frame.id === id) return { frame, updates }
        if (frame.method === acpMethods.sessionUpdate && frame.params !== undefined) {
          const notification = yield* decodeUpdate(frame.params)
          updates.push(notification.update)
        }
      }
    })

  return { kernel, call } satisfies Harness
})

const withHarness = <A, E>(body: (harness: Harness) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const built = yield* harness
    return yield* body(built)
  }).pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.provide(NodeServices.layer), Effect.scoped)

const replyOf = <S extends Schema.Constraint>(schema: S, frame: Frame) => Schema.decodeUnknownEffect(schema)(frame.result)

describe('acp agent', () => {
  it.effect('initialize advertises protocol 1 and session loading', () =>
    withHarness(h =>
      Effect.gen(function* () {
        const { frame } = yield* h.call(acpMethods.initialize, { protocolVersion: 1, clientCapabilities: {} })
        const reply = yield* replyOf(InitializeReply, frame)
        assert.strictEqual(reply.protocolVersion, 1)
        assert.isTrue(reply.agentCapabilities.loadSession)
        // `session/list` support is the object `{}`, never `true` (schema v1 `SessionListCapabilities`).
        assert.deepStrictEqual(reply.agentCapabilities.sessionCapabilities, { list: {} })
      }),
    ),
  )

  it.effect('session/new creates a thread, and a foreign cwd is refused', () =>
    withHarness(h =>
      Effect.gen(function* () {
        const { frame } = yield* h.call(acpMethods.newSession, { cwd: project, mcpServers: [] })
        const { sessionId } = yield* replyOf(SessionReply, frame)
        const thread = yield* h.kernel.invoke(threadsGet, { thread: sessionId })
        assert.strictEqual(thread.title, 'ACP session')
        assert.strictEqual(thread.project, project)

        const refused = yield* h.call(acpMethods.newSession, { cwd: elsewhere, mcpServers: [] })
        assert.strictEqual(refused.frame.error?.code, -32602)
        assert.include(refused.frame.error?.message, 'notre acp')
      }),
    ),
  )

  it.effect('session/load replays the stored messages before its response', () =>
    withHarness(h =>
      Effect.gen(function* () {
        const created = yield* h.call(acpMethods.newSession, { cwd: project, mcpServers: [] })
        const { sessionId } = yield* replyOf(SessionReply, created.frame)
        yield* h.kernel.invoke(messagesSend, {
          thread: sessionId,
          parts: [
            { _tag: 'Text', text: 'one' },
            { _tag: 'Text', text: 'two' },
          ],
        })

        const { frame, updates } = yield* h.call(acpMethods.loadSession, { sessionId, cwd: project, mcpServers: [] })
        assert.deepStrictEqual(frame.error, undefined)
        assert.deepStrictEqual(frame.result, {})
        assert.deepStrictEqual(
          updates.map(update => (update.sessionUpdate === 'user_message_chunk' ? update.content.text : update.sessionUpdate)),
          ['one', 'two'],
        )
      }),
    ),
  )

  it.effect('session/list includes the session with its title', () =>
    withHarness(h =>
      Effect.gen(function* () {
        const created = yield* h.call(acpMethods.newSession, { cwd: project, mcpServers: [] })
        const { sessionId } = yield* replyOf(SessionReply, created.frame)
        const listed = yield* h.call(acpMethods.listSessions, {})
        const reply = yield* replyOf(SessionListReply, listed.frame)
        const session = reply.sessions.find(entry => entry.sessionId === sessionId)
        assert.strictEqual(session?.title, 'ACP session')
        assert.strictEqual(session?.cwd, project)
      }),
    ),
  )
})
