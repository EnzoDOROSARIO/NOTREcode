import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { layerStaticTokens } from '@notrecode/transport'
import { type Duration, Effect, Option, Queue, Schema, Stream } from 'effect'
import { HttpEffect } from 'effect/http'
import { makeHttpApp, type McpServeOptions, mcpPlugin } from '../src/index.ts'
import { notesPlugin } from './fixtures/notes.ts'
import { services } from './harness.ts'

const token = 'test-token-eliciting-client'
/** The token stands for the MCP client itself, on behalf of the person using it: the caller stdio builds from `onBehalfOf`. */
const client = { participant: { id: 'mcp:eliciting-client', kind: 'mcp' as const, onBehalfOf: { id: 'owner', kind: 'human' as const } }, scope: {} }

/** One JSON-RPC message of an answer body: a request the server makes (`method`), or a reply (`id`, `result`). */
const Message = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Json),
  result: Schema.optionalKey(Schema.Json),
})
type Message = typeof Message.Type

const parseMessage = Schema.decodeUnknownOption(Schema.fromJsonString(Message))
const parseNotes = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Json)))
const decodeParams = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }))

/** The JSON-RPC messages of one answer body, as their SSE frames arrive (an elicitation pauses the body mid-answer). */
const messagesOf = (response: Response) =>
  Stream.fromReadableStream<Uint8Array, string>({
    evaluate: () => {
      if (response.body === null) throw new Error('the MCP answer carries no body')
      return response.body
    },
    onError: error => `the MCP answer body could not be read: ${String(error)}`,
  }).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter(line => line.startsWith('data: ')),
    Stream.map(line => line.slice('data: '.length)),
  )

/**
 * The Streamable HTTP endpoint of one installation, served in process: no port, no socket. The body of the POST that is
 * waiting on an elicitation carries the request, so a client answers it with a second POST, like a socket client does.
 */
const endpoint = (kernel: KernelShape, options: Partial<McpServeOptions> = {}) =>
  Effect.gen(function* () {
    const app = yield* makeHttpApp({ kernel, onBehalfOf: client.participant.onBehalfOf ?? client.participant, path: '/mcp', ...options }).pipe(
      Effect.provide(layerStaticTokens(new Map([[token, client]]))),
    )
    const handler = HttpEffect.toWebHandler(app)
    const headers = {
      authorization: `Bearer ${token}`,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    }
    const post = (message: typeof Schema.Json.Type, session: string | undefined) =>
      Effect.promise(() =>
        handler(
          new Request('http://notrecode.local/mcp', {
            method: 'POST',
            headers: session === undefined ? headers : { ...headers, 'mcp-session-id': session },
            body: JSON.stringify(message),
          }),
        ),
      )
    const textOf = (message: typeof Schema.Json.Type, session: string | undefined) =>
      post(message, session).pipe(Effect.flatMap(response => Effect.promise(() => response.text())))
    const opened = yield* post(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: { elicitation: {} }, clientInfo: { name: 'eliciting-client', version: '0' } },
      },
      undefined,
    )
    const session = opened.headers.get('mcp-session-id')
    assert.isNotNull(session)
    if (session === null) return yield* Effect.die(new Error('the handshake handed out no session id'))
    yield* textOf({ jsonrpc: '2.0', method: 'notifications/initialized' }, session)

    return { post, textOf, session }
  })

const some = <A>(option: Option.Option<A>, missing: string) => (Option.isSome(option) ? Effect.succeed(option.value) : Effect.die(new Error(missing)))

/** The first message of one answer body that `wanted` accepts, if it arrives within `within`. */
const takeUntil = (incoming: Queue.Dequeue<string>, wanted: (message: Message) => boolean, within: Duration.Input) =>
  Queue.take(incoming).pipe(Effect.map(parseMessage), Effect.repeat({ until: Option.exists(wanted) }), Effect.timeoutOption(within), Effect.map(Option.flatten))

/** Starts collecting one answer body's messages, so a test can answer a request that pauses it. */
const watch = (response: Response) =>
  Effect.gen(function* () {
    const incoming = yield* Queue.unbounded<string>()
    yield* Stream.runForEach(messagesOf(response), message => Queue.offer(incoming, message)).pipe(Effect.forkScoped)

    return incoming
  })

const toolCall = (id: number, name: string, args: typeof Schema.Json.Type) => ({
  jsonrpc: '2.0' as const,
  id,
  method: 'tools/call',
  params: { name, arguments: args },
})

const Answered = Schema.Struct({
  content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) })),
  isError: Schema.optionalKey(Schema.Boolean),
})

/** What one `tools/call` answer says: its text, whether it is an error, and the notes its text lists. */
const answerOf = (message: Message) => {
  const answered = Schema.decodeUnknownOption(Answered)(message.result ?? {})
  if (answered._tag === 'None') return { text: JSON.stringify(message.result), isError: true, notes: Number.NaN }
  const text = answered.value.content.flatMap(block => (block.type === 'text' ? [block.text ?? ''] : [])).join('')
  const listed = parseNotes(text)
  return { text, isError: answered.value.isError === true, notes: Option.match(listed, { onNone: () => Number.NaN, onSome: notes => notes.length }) }
}

const answerTo = (body: string) =>
  Effect.gen(function* () {
    return answerOf(yield* some(parseMessage(body), 'the answer is not a JSON-RPC message'))
  })

/** The answer the client's user gives an elicited approval, and the tool result the paused call then produces. */
const callWithAnswer = (
  server: { post: (message: typeof Schema.Json.Type, session: string | undefined) => Effect.Effect<Response>; session: string },
  answer: 'accept' | 'decline' | 'cancel',
) =>
  Effect.gen(function* () {
    const pending = yield* server.post(toolCall(2, 'notes.add', { text: 'from mcp' }), server.session)
    const incoming = yield* watch(pending)
    const asked = yield* some(
      yield* takeUntil(incoming, message => message.method === 'elicitation/create', '5 seconds'),
      'the client declared elicitation but the Ask guard never asked it',
    )
    const params = yield* some(decodeParams(asked.params), 'the elicitation carries no message')
    assert.match(params.message, /^notes\.add asks for approval: MCP callers need approval to add notes\./)
    yield* server.post(
      { jsonrpc: '2.0', id: asked.id ?? 0, result: answer === 'accept' ? { action: 'accept', content: { approve: true } } : { action: answer } },
      server.session,
    )
    return yield* Queue.take(incoming).pipe(Effect.timeoutOption('5 seconds'), Effect.map(Option.flatMap(parseMessage)))
  })

const noteCount = (server: { textOf: (message: typeof Schema.Json.Type, session: string | undefined) => Effect.Effect<string>; session: string }) =>
  Effect.gen(function* () {
    return (yield* answerTo(yield* server.textOf(toolCall(9, 'notes.list', {}), server.session))).notes
  })

describe('MCP elicitation', () => {
  it.live('an accepted approval writes the note once; a declined or a cancelled one writes nothing', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([mcpPlugin({ defaultExposures: false }), notesPlugin], { approvalIssuers: ['mcp'] })
        const server = yield* endpoint(kernel)

        const accepted = yield* some(yield* callWithAnswer(server, 'accept'), 'the accepted call never answered')
        assert.isFalse(answerOf(accepted).isError)
        assert.strictEqual(yield* noteCount(server), 1)

        const declined = yield* some(yield* callWithAnswer(server, 'decline'), 'the declined call never answered')
        assert.isTrue(answerOf(declined).isError)
        assert.strictEqual(yield* noteCount(server), 1)

        yield* callWithAnswer(server, 'cancel')
        assert.strictEqual(yield* noteCount(server), 1)
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('with elicitation off the same call gets the approval hint instead of a request, and writes nothing', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([mcpPlugin({ defaultExposures: false }), notesPlugin], { approvalIssuers: ['mcp'] })
        const server = yield* endpoint(kernel, { approvals: 'deny' })
        const refused = yield* answerTo(yield* server.textOf(toolCall(2, 'notes.add', { text: 'from mcp' }), server.session))
        assert.isTrue(refused.isError)
        assert.match(refused.text, /notes\.add needs a human's approval \(MCP callers need approval to add notes\)/)
        assert.strictEqual(yield* noteCount(server), 0)
      }),
    ).pipe(Effect.provide(services())),
  )
})
