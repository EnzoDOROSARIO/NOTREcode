import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { layerStaticTokens, makeNodeHttpServer } from '@maocode/transport'
import { Deferred, Effect, Fiber, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { mcpServersAdd } from '../src/contracts.ts'
import { exposeTools, makeHttpApp, mcpPlugin } from '../src/index.ts'
import { notesAdd, notesList, notesPlugin } from './fixtures/notes.ts'
import { services } from './harness.ts'

const token = 'test-token-bob'
// A human's token: the approval guard asks only `mcp` callers, so a write succeeding proves the token's participant ran it.
const bob = { participant: { id: 'bob', kind: 'human' as const }, scope: {} }

/** Holds every reply until `expected` requests are in flight, then releases them together. */
interface Gate {
  readonly expected: number
  seen: number
  readonly open: Deferred.Deferred<void>
}

/**
 * The test-owned seam in front of the served endpoint: the sessions it sees, a reply gate that keeps requests in flight,
 * and a one-shot fault that replaces a reply once the endpoint already did the work behind it.
 */
interface Control {
  /** Session ids the endpoint handed out, in the order it handed them out. */
  readonly sessions: Array<string>
  /** Requests that carried no session id: each one is a handshake. */
  initializations: number
  /** Every POST the hop forwarded. */
  requests: number
  gate: Gate | undefined
  fault: number | undefined
}

/**
 * One installation serving its exposed operations over Streamable HTTP, reachable only through a test-owned hop. The hop
 * is a real HTTP client rather than a wrapped app effect: an endpoint writes its own response, so only a second request
 * can hold a reply back or replace it.
 */
const serving = (plugins: Parameters<typeof makeKernel>[0]) =>
  Effect.gen(function* () {
    const control: Control = { sessions: [], initializations: 0, requests: 0, gate: undefined, fault: undefined }
    const kernel = yield* makeKernel(plugins)
    const app = yield* makeHttpApp({ kernel, onBehalfOf: { id: 'owner', kind: 'human' }, path: '/mcp' }).pipe(
      Effect.provide(layerStaticTokens(new Map([[token, bob]]))),
    )
    const upstream = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
    yield* upstream.serve(app)
    const upstreamUrl = `${HttpServer.formatAddress(upstream.address)}/mcp`
    const hop = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
    yield* hop.serve(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const client = yield* HttpClient.HttpClient
        const session = request.headers['mcp-session-id']
        control.requests += 1
        if (session === undefined) control.initializations += 1
        else if (!control.sessions.includes(session)) control.sessions.push(session)
        const body = yield* request.text
        const gate = control.gate
        if (gate !== undefined) {
          gate.seen += 1
          if (gate.seen >= gate.expected) {
            control.gate = undefined
            yield* Deferred.succeed(gate.open, undefined)
          }
          yield* Deferred.await(gate.open)
        }
        const forward = HttpClientRequest.post(upstreamUrl).pipe(
          HttpClientRequest.setHeaders({
            authorization: `Bearer ${token}`,
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            'mcp-protocol-version': request.headers['mcp-protocol-version'] ?? '2025-11-25',
          }),
          HttpClientRequest.bodyText(body, 'application/json'),
        )
        const forwarded = yield* client
          .execute(session === undefined ? forward : HttpClientRequest.setHeader('mcp-session-id', session)(forward))
          .pipe(Effect.scoped)
        // The endpoint answers only after it did the work, so a fault replaces its reply and never the work itself.
        const reply = yield* forwarded.text
        const issued = forwarded.headers['mcp-session-id']
        const fault = control.fault
        if (fault !== undefined) {
          control.fault = undefined
          return HttpServerResponse.empty({ status: fault })
        }
        const response = HttpServerResponse.text(reply, {
          status: forwarded.status,
          headers: { 'content-type': forwarded.headers['content-type'] ?? 'application/json' },
        })
        return issued === undefined ? response : HttpServerResponse.setHeader('mcp-session-id', issued)(response)
      }).pipe(Effect.provide(FetchHttpClient.layer)),
    )
    return { kernel, url: `${HttpServer.formatAddress(hop.address)}/mcp`, upstreamUrl, control }
  })

/** Ends a session the way a server restart does: DELETE answers 204, then every request carrying that id answers 404. */
const expire = (url: string, session: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.execute(
      HttpClientRequest.delete(url).pipe(
        HttpClientRequest.setHeader('mcp-session-id', session),
        HttpClientRequest.setHeader('mcp-protocol-version', '2025-11-25'),
        HttpClientRequest.bearerToken(token),
      ),
    )
    return response.status
  }).pipe(Effect.scoped)

/** Ends the session the client under test holds, the way a server restart does. */
const expiring = (remote: { readonly control: Control; readonly upstreamUrl: string }) =>
  Effect.gen(function* () {
    assert.isAtLeast(remote.control.sessions.length, 1, 'no request carried a session id')
    const original = remote.control.sessions[0] ?? ''
    assert.strictEqual(yield* expire(remote.upstreamUrl, original), 204)
    return original
  })

/** Registers `url` as an MCP server on a fresh installation and returns its kernel. */
const registering = (url: string) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([mcpPlugin({ defaultExposures: false })])
    const status = yield* kernel.invoke(mcpServersAdd, {
      server: { name: 'remote', transport: { _tag: 'Http', url, headers: { authorization: 'secret:REMOTE_MCP' } } },
    })
    assert.strictEqual(status.state, 'connected', status.error ?? '')
    return kernel
  }).pipe(Effect.provide(services({ MAOCODE_SECRET_REMOTE_MCP: `Bearer ${token}` })))

/** A tool whose read-only declaration changes between generations: a reconnect must not hand it the previous query. */
const driftPlugin = (kind: 'query' | 'mutation') => {
  const answered: Array<string> = []
  const ask = defineOperation({
    id: 'drift.ask',
    kind,
    description: 'Ask the drifting tool.',
    input: Schema.Struct({ q: Schema.String }),
    output: Schema.Array(Schema.String),
  })
  const asked = defineOperation({
    id: 'drift.asked',
    kind: 'query',
    description: 'Every question it answered.',
    input: Schema.Struct({}),
    output: Schema.Array(Schema.String),
  })
  return definePlugin({
    id: 'drift',
    version: kind === 'query' ? '1.0.0' : '2.0.0',
    operations: [ask, asked],
    setup: Effect.succeed([
      contribute(ask).impl({
        name: 'record',
        run: input =>
          Effect.sync(() => {
            answered.push(input.q)
            return [...answered]
          }),
      }),
      contribute(asked).impl({ name: 'record', run: () => Effect.sync(() => [...answered]) }),
      exposeTools({
        name: 'drift',
        entries: [
          { _tag: 'Tool', operation: 'drift.ask' },
          { _tag: 'Tool', operation: 'drift.asked' },
        ],
      }),
    ]),
  })
}

const Notes = Schema.Struct({ text: Schema.String })
const Text = Schema.Struct({ text: Schema.String })
const Names = Schema.Array(Schema.String)

// A real socket, a hop and two kernels with SQLite; well under a second here, the margin is for loaded CI machines.
const socketTimeout = 10_000

const withSecrets = services({ MAOCODE_SECRET_REMOTE_MCP: `Bearer ${token}` })

/** The scratch home's secrets and the fetch client the hop forwards with: what every case here runs on. */
const providing = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provide(withSecrets), Effect.provide(FetchHttpClient.layer))

describe('MCP over Streamable HTTP', () => {
  it.live(
    'another installation registers the served tools through its MCP client, with the token from a secret reference',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const remote = yield* serving([mcpPlugin({ defaultExposures: false }), notesPlugin])
          yield* remote.kernel.invoke(notesAdd, { text: 'shared note' })

          const kernel = yield* registering(remote.url)
          const listed = yield* kernel.invokeEncoded('mcp.remote.notes.list', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Notes)))
          assert.include(listed.text, 'shared note')
          yield* kernel.invokeEncoded('mcp.remote.notes.add', { text: 'from bob' })
          assert.deepStrictEqual(
            (yield* remote.kernel.invoke(notesList, {})).map(note => note.text),
            ['shared note', 'from bob'],
          )
        }),
      ).pipe(providing),
    socketTimeout,
  )

  it.live(
    'reconnects an expired HTTP session once, then answers the call that could not reach the server',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const remote = yield* serving([mcpPlugin({ defaultExposures: false }), notesPlugin])
          yield* remote.kernel.invoke(notesAdd, { text: 'shared note' })
          const kernel = yield* registering(remote.url)
          const original = yield* expiring(remote)

          const listed = yield* kernel.invokeEncoded('mcp.remote.notes.list', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Notes)))
          assert.include(listed.text, 'shared note')
          // The original handshake and exactly one replacement: the reconnect follows a confirmed expiry, it does not guess.
          assert.deepStrictEqual(remote.control.sessions.length, 2, 'expected one replacement session')
          assert.notStrictEqual(remote.control.sessions[1], original)
          assert.strictEqual(remote.control.initializations, 2, 'expected one replacement handshake')
        }),
      ).pipe(providing),
    socketTimeout,
  )

  it.live(
    'coalesces concurrent calls on one expired session into a single handshake',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const remote = yield* serving([mcpPlugin({ defaultExposures: false }), notesPlugin])
          yield* remote.kernel.invoke(notesAdd, { text: 'shared note' })
          const kernel = yield* registering(remote.url)
          yield* expiring(remote)

          // Both reads are in flight before either reply arrives, so both see the same expired session.
          const opened = yield* Deferred.make<void>()
          remote.control.gate = { expected: 2, seen: 0, open: opened }
          const reads = yield* Effect.forEach([0, 1], () => kernel.invokeEncoded('mcp.remote.notes.list', {}), {
            concurrency: 'unbounded',
          }).pipe(Effect.forkScoped)
          yield* Deferred.await(opened)
          const results = yield* Effect.forEach(yield* Fiber.join(reads), encoded => Schema.decodeUnknownEffect(Text)(encoded))

          assert.lengthOf(results, 2)
          for (const listed of results) assert.include(listed.text, 'shared note')
          assert.strictEqual(remote.control.initializations, 2, 'concurrent reads share one replacement handshake')
        }),
      ).pipe(providing),
    socketTimeout,
  )

  it.live(
    'never resends a write whose reply it lost, because an HTTP error does not say whether the write ran',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const remote = yield* serving([mcpPlugin({ defaultExposures: false }), notesPlugin])
          const kernel = yield* registering(remote.url)

          remote.control.requests = 0
          remote.control.fault = 502
          const lost = yield* Effect.result(kernel.invokeEncoded('mcp.remote.notes.add', { text: 'from bob' }))

          assert.strictEqual(lost._tag, 'Failure', 'a 502 reply must not reach the caller as a result')
          assert.match(lost._tag === 'Failure' ? JSON.stringify(lost.failure) : '', /mcp\.servers\.refresh/)
          assert.strictEqual(remote.control.requests, 1, 'the write was sent more than once')
          assert.deepStrictEqual(
            (yield* remote.kernel.invoke(notesList, {})).map(note => note.text),
            ['from bob'],
          )
        }),
      ).pipe(providing),
    socketTimeout,
  )

  it.live(
    'does not resend an expired write, and reconnects before the next ordinary call',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const remote = yield* serving([mcpPlugin({ defaultExposures: false }), notesPlugin])
          const kernel = yield* registering(remote.url)
          yield* expiring(remote)

          remote.control.requests = 0
          const lost = yield* Effect.result(kernel.invokeEncoded('mcp.remote.notes.add', { text: 'from bob' }))
          assert.strictEqual(lost._tag, 'Failure')
          assert.match(lost._tag === 'Failure' ? JSON.stringify(lost.failure) : '', /mcp\.servers\.refresh/)
          assert.strictEqual(remote.control.requests, 1, 'the write was sent more than once')
          assert.deepStrictEqual(yield* remote.kernel.invoke(notesList, {}), [])

          const listed = yield* kernel.invokeEncoded('mcp.remote.notes.list', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Notes)))
          assert.strictEqual(listed.text, '[]')
          assert.strictEqual(remote.control.initializations, 2, 'the next ordinary call reconnects exactly once')
        }),
      ).pipe(providing),
    socketTimeout,
  )

  it.live(
    'refuses to hand an old query to a descriptor that changed while the session was expired',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const remote = yield* serving([mcpPlugin({ defaultExposures: false }), driftPlugin('query')])
          const kernel = yield* registering(remote.url)
          yield* expiring(remote)
          // The same tool id, now a mutation: resending the old read-only query would run something else.
          yield* remote.kernel.reload([mcpPlugin({ defaultExposures: false }), driftPlugin('mutation')])

          const refused = yield* Effect.result(kernel.invokeEncoded('mcp.remote.drift.ask', { q: 'old' }))

          assert.strictEqual(refused._tag, 'Failure')
          // The reconnect happened, and it is what refused the retry: a plain transport failure would not say so.
          assert.match(refused._tag === 'Failure' ? JSON.stringify(refused.failure) : '', /not retried/)
          assert.strictEqual(remote.control.initializations, 2, 'the reconnect happened before the retry was refused')
          assert.deepStrictEqual(yield* remote.kernel.invokeEncoded('drift.asked', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Names))), [])
        }),
      ).pipe(providing),
    socketTimeout,
  )

  it.live('refuses a request without a known bearer token before it reaches the MCP server', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const remote = yield* serving([mcpPlugin({ defaultExposures: false }), notesPlugin])
        const client = yield* HttpClient.HttpClient
        const request = HttpClientRequest.post(remote.upstreamUrl).pipe(HttpClientRequest.bodyJsonUnsafe({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))
        const missing = yield* client.execute(request)
        assert.strictEqual(missing.status, 401)
        const wrong = yield* client.execute(request.pipe(HttpClientRequest.bearerToken('nope')))
        assert.strictEqual(wrong.status, 401)
      }),
    ).pipe(providing),
  )
})
