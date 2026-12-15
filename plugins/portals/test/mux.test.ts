import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect, Layer, Queue, Ref, Stream } from 'effect'
import { HttpClient, HttpServer, HttpServerError, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { type PortalForwardOptions, forwardPortal } from '../src/forward.ts'
import { type PortalClient, type PortalDuplex, clientMux, serveMux } from '../src/mux.ts'
import { type PortalWsFrame, defaultMaxPayload, decodeWire, encodeWire, recordKind } from '../src/wire.ts'

/**
 * The portal mux carries many HTTP exchanges and long-lived WebSocket frames over one channel of small binary records.
 * These tests run the real mux over an in-memory pipe against a real `effect/http` server (and its WebSocket echo), so a
 * framing bug, a lost frame or a reset path shows up as a wrong body instead of a mocked call count.
 */

/** Deterministic bytes: the same request twice returns the same body, so a byte-equal assertion means something. */
const bytesOf = (options: { readonly seed: number; readonly size: number }) =>
  Uint8Array.from({ length: options.size }, (_, index) => (options.seed + index * 31) % 251)

const concat = (left: Uint8Array, right: Uint8Array) => {
  const out = new Uint8Array(left.length + right.length)
  out.set(left)
  out.set(right, left.length)
  return out
}

const collectBytes = <E>(stream: Stream.Stream<Uint8Array, E>) => Stream.runFold(stream, () => new Uint8Array(0), concat)

/** A real loopback listener's port, closed when the test scope closes. */
const listenerPort = Effect.map(makeNodeHttpServer({ port: 0, host: '127.0.0.1' }), server => Number(new URL(HttpServer.formatAddress(server.address)).port))

/** A port nothing listens on: bind one, read its port, close it again. */
const closedPort = Effect.scoped(listenerPort)

interface Fixture {
  /** The loopback origin the fixture server was bound to, for absolute `Location` headers. */
  readonly base: Ref.Ref<string>
  /** How many upstream WebSocket connections the fixture accepted. */
  readonly sockets: Ref.Ref<number>
}

const headersRecord = (request: HttpServerRequest.HttpServerRequest) => {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(request.headers)) out[name] = value
  return out
}

/** Echoes every WebSocket frame, the shape Vite's HMR socket has after its `connected` greeting. */
const echoSocket = (state: Fixture, socket: Socket.Socket) =>
  Effect.scoped(
    Effect.gen(function* () {
      const reader = yield* socket.reader
      const writer = yield* socket.writer
      yield* Ref.update(state.sockets, count => count + 1)
      yield* Effect.gen(function* () {
        for (;;) {
          const frames = yield* reader.pull
          for (const frame of frames) yield* writer.write(frame)
        }
      }).pipe(Effect.catchTag('SocketError', () => Effect.void))
    }),
  ).pipe(Effect.as(HttpServerResponse.empty()))

/** The upstream dev server a portal forwards to: bodies, headers echo, an absolute redirect, a WebSocket echo. */
const fixtureApp = (
  state: Fixture,
): Effect.Effect<HttpServerResponse.HttpServerResponse, HttpServerError.HttpServerError | Socket.SocketError, HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const path = request.url.split('?')[0] ?? ''
    if (request.headers.upgrade?.toLowerCase() === 'websocket') {
      const socket = yield* request.upgrade
      return yield* echoSocket(state, socket)
    }
    const body = /^\/body\/(\d+)\/(\d+)$/.exec(path)
    if (body !== null) return HttpServerResponse.uint8Array(bytesOf({ seed: Number(body[1]), size: Number(body[2]) }))
    if (path === '/hello') return HttpServerResponse.text('hello portal')
    if (path === '/echo-headers') return HttpServerResponse.text(JSON.stringify(headersRecord(request)))
    if (path === '/echo-body') {
      const received = yield* request.text
      return HttpServerResponse.text(JSON.stringify({ contentType: request.headers['content-type'] ?? null, body: received }))
    }
    if (path === '/old') return HttpServerResponse.redirect(`${yield* Ref.get(state.base)}/new`)

    return HttpServerResponse.text('missing', { status: 404 })
  })

interface Harness {
  readonly client: PortalClient
  readonly fixtures: Fixture
  /** Records the host wrote, how many and the largest. */
  readonly hostRecords: Ref.Ref<number>
  readonly hostRecordMax: Ref.Ref<number>
  readonly port: number
  readonly origin: string
}

interface HarnessOptions {
  /** Forward to a port nothing listens on, to exercise the reset path. */
  readonly down?: boolean | undefined
}

const harness = (options: HarnessOptions = {}) =>
  Effect.gen(function* () {
    const fixtures: Fixture = { base: yield* Ref.make(''), sockets: yield* Ref.make(0) }
    const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
    yield* server.serve(fixtureApp(fixtures))
    const base = HttpServer.formatAddress(server.address)
    yield* Ref.set(fixtures.base, base)
    const upstream = Number(new URL(base).port)
    const port = options.down === true ? yield* closedPort : upstream
    const origin = 'http://ptl_abc.portal.localhost:7100'
    const httpClient = yield* HttpClient.HttpClient
    const forward: PortalForwardOptions = { client: httpClient, port, origin, viewer: 'human' }

    const toHost = yield* Queue.unbounded<Uint8Array>()
    const toViewer = yield* Queue.unbounded<Uint8Array>()
    const hostRecords = yield* Ref.make(0)
    const hostRecordMax = yield* Ref.make(0)
    const count = (record: Uint8Array) =>
      Effect.andThen(
        Ref.update(hostRecords, n => n + 1),
        Ref.update(hostRecordMax, max => Math.max(max, record.length)),
      )
    const host: PortalDuplex<never> = {
      send: record => Queue.offer(toViewer, record).pipe(Effect.andThen(count(record)), Effect.asVoid),
      receive: Queue.take(toHost),
    }
    const viewer: PortalDuplex<never> = {
      send: record => Queue.offer(toHost, record).pipe(Effect.asVoid),
      receive: Queue.take(toViewer),
    }

    yield* serveMux({ duplex: host, open: request => forwardPortal(forward)(request) }).pipe(Effect.forkScoped)
    const client = yield* clientMux({ duplex: viewer, maxPayload: defaultMaxPayload })

    return { client, fixtures, hostRecords, hostRecordMax, port, origin } satisfies Harness
  })

const environment = Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerUndici, Socket.layerWebSocketConstructorGlobal)

const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.scoped, Effect.provide(environment))

describe('portal wire', () => {
  it.live('rejects an oversized record, an unknown type and the reserved stream 0', () =>
    Effect.gen(function* () {
      const oversized = yield* Effect.flip(encodeWire({ _tag: 'Data', stream: 1, bytes: new Uint8Array(defaultMaxPayload) }, { maxPayload: defaultMaxPayload }))
      assert.strictEqual(oversized.reason, 'too-large', 'a record over the budget would break the iroh carrier')

      const overBudget = yield* Effect.flip(decodeWire(new Uint8Array(defaultMaxPayload + 1), { maxPayload: defaultMaxPayload }))
      assert.strictEqual(overBudget.reason, 'too-large')

      const unknown = yield* Effect.flip(decodeWire(Uint8Array.of(0x7f, 0, 0, 0, 1)))
      assert.strictEqual(unknown.reason, 'unknown-type')

      const reserved = yield* Effect.flip(decodeWire(Uint8Array.of(recordKind.end, 0, 0, 0, 0)))
      assert.strictEqual(reserved.reason, 'reserved-stream', 'stream 0 is reserved, so an unset id can never address a stream')

      const truncated = yield* Effect.flip(decodeWire(Uint8Array.of(recordKind.end, 0, 0)))
      assert.strictEqual(truncated.reason, 'truncated')

      const roundTrip = yield* encodeWire({ _tag: 'Reset', stream: 7, reason: 'upstream refused' })
      const decoded = yield* decodeWire(roundTrip)
      assert.deepStrictEqual(decoded, { _tag: 'Reset', stream: 7, reason: 'upstream refused' })
    }),
  )
})

describe('portal mux', () => {
  it.live('coalesces a small response into one record and streams a large one byte-equal', () =>
    provided(
      Effect.gen(function* () {
        const { client, hostRecords } = yield* harness()

        const before = yield* Ref.get(hostRecords)
        const small = yield* client.request({ method: 'GET', path: '/hello', headers: {} })
        assert.deepStrictEqual(yield* collectBytes(small.body), new TextEncoder().encode('hello portal'))
        assert.strictEqual((yield* Ref.get(hostRecords)) - before, 1, 'a response that fits one record travels as one record')

        const size = 300 * 1024
        const large = yield* client.request({ method: 'GET', path: `/body/7/${size}`, headers: {} })
        assert.deepStrictEqual(yield* collectBytes(large.body), bytesOf({ seed: 7, size }), '300 KiB arrives byte-equal')
        assert.isAbove((yield* Ref.get(hostRecords)) - before, 1, 'a large response is split into several records')
      }),
    ),
  )

  it.live(
    'carries 300 requests at 8 in parallel and 20 at once over one channel',
    () =>
      provided(
        Effect.gen(function* () {
          const { client, hostRecordMax } = yield* harness()
          const sizes = Array.from({ length: 300 }, (_, index) => 128 + ((index * 37) % 1_800))
          const answered = yield* Effect.forEach(
            sizes,
            (size, index) =>
              Effect.gen(function* () {
                const conversation = yield* client.request({ method: 'GET', path: `/body/${index}/${size}`, headers: {} })

                return { index, expected: bytesOf({ seed: index, size }), body: yield* collectBytes(conversation.body) }
              }),
            { concurrency: 8 },
          )
          for (const { index, expected, body } of answered) assert.deepStrictEqual(body, expected, `request ${index} came back byte-equal`)

          const burst = yield* Effect.forEach(
            Array.from({ length: 20 }, (_, index) => index),
            index =>
              Effect.gen(function* () {
                const conversation = yield* client.request({ method: 'GET', path: `/body/${index}/2048`, headers: {} })
                return yield* collectBytes(conversation.body)
              }),
            { concurrency: 20 },
          )
          for (const [index, body] of burst.entries())
            assert.deepStrictEqual(body, bytesOf({ seed: index, size: 2048 }), 'a 20-way burst shares the same channel')

          assert.isAtMost(yield* Ref.get(hostRecordMax), defaultMaxPayload, 'every record fits the budget')
        }),
      ),
    30_000, // 300 real request/response round trips through a local HTTP server; this machine runs under load 20-45.
  )

  it.live(
    'keeps one WebSocket open through a request burst and echoes text and binary frames',
    () =>
      provided(
        Effect.gen(function* () {
          const { client, fixtures, port } = yield* harness()
          const upgraded = yield* client.upgrade({ path: '/ws', protocols: ['vite-hmr'] })
          assert.strictEqual(upgraded._tag, 'Upgraded')
          if (upgraded._tag !== 'Upgraded') return
          // The frames stream is subscribed once, as the gateway's browser socket does: it carries every frame.
          const frames = yield* Queue.unbounded<PortalWsFrame>()
          yield* upgraded.frames.pipe(
            Stream.runForEach(frame => Queue.offer(frames, frame)),
            Effect.forkScoped,
          )
          const nextFrameOf = Queue.take(frames)

          yield* upgraded.send({ _tag: 'Text', text: '{"type":"connected"}' })
          assert.deepStrictEqual(yield* nextFrameOf, { _tag: 'Text', text: '{"type":"connected"}' })

          yield* Effect.forEach(
            Array.from({ length: 300 }, (_, index) => index),
            index =>
              Effect.gen(function* () {
                const conversation = yield* client.request({ method: 'GET', path: `/body/${index}/256`, headers: {} })
                assert.deepStrictEqual(yield* collectBytes(conversation.body), bytesOf({ seed: index, size: 256 }))
              }),
            { concurrency: 8 },
          )
          // The HMR socket stayed open and ordered through 300 exchanges: the next frame still crosses it.
          yield* upgraded.send({ _tag: 'Binary', bytes: Uint8Array.of(1, 2, 3) })
          assert.deepStrictEqual(yield* nextFrameOf, { _tag: 'Binary', bytes: Uint8Array.of(1, 2, 3) })
          assert.strictEqual(yield* Ref.get(fixtures.sockets), 1, `one upstream WebSocket on 127.0.0.1:${port} carried every frame`)

          // Close it before the scope does: the fixture server waits for its open WebSockets when it stops.
          yield* upgraded.send({ _tag: 'Close', code: 1000, reason: 'test done' })
        }),
      ),
    30_000, // a real WebSocket plus 300 HTTP exchanges on the same channel; this machine runs under load 20-45.
  )

  it.live('rewrites an upstream Location and strips notrecode cookies, authorization and the browser Host', () =>
    provided(
      Effect.gen(function* () {
        const { client, origin, port } = yield* harness()
        const echoed = yield* client.request({
          method: 'GET',
          path: '/echo-headers',
          headers: {
            cookie: 'notre_portal_ptl_abc=s3cret; theme=dark',
            authorization: 'Bearer token',
            host: 'ptl_abc.portal.localhost:7100',
            accept: 'text/html',
          },
        })
        const received: Record<string, string> = JSON.parse(new TextDecoder().decode(yield* collectBytes(echoed.body)))
        assert.strictEqual(received.cookie, 'theme=dark', 'the NOTREcode portal cookie never reaches the local app')
        assert.isUndefined(received.authorization)
        assert.strictEqual(received.host, `127.0.0.1:${port}`, 'the upstream app sees its own Host, so Vite needs no allowedHosts entry')
        assert.strictEqual(received['accept-encoding'], 'identity', 'no gzip, so the body needs no decoding before framing')
        assert.strictEqual(received['x-forwarded-host'], 'ptl_abc.portal.localhost:7100')
        assert.strictEqual(received['x-forwarded-proto'], 'http')
        assert.strictEqual(received['x-notre-portal-viewer'], 'human')
        assert.strictEqual(received.accept, 'text/html')

        // A form or JSON POST keeps its body and its content-type all the way to the local app.
        const posted = yield* client.request({
          method: 'POST',
          path: '/echo-body',
          headers: { 'content-type': 'application/json' },
          body: Stream.make(new TextEncoder().encode('{"hello":"portal"}')),
        })
        const postReceived: { readonly contentType: string | null; readonly body: string } = JSON.parse(
          new TextDecoder().decode(yield* collectBytes(posted.body)),
        )
        assert.deepStrictEqual(postReceived, { contentType: 'application/json', body: '{"hello":"portal"}' })

        const moved = yield* client.request({ method: 'GET', path: '/old', headers: {} })
        assert.strictEqual(moved.head.status, 302)
        assert.strictEqual(moved.head.headers.location, `${origin}/new`, 'an absolute upstream Location points at the portal origin')
      }),
    ),
  )

  it.live('resets the stream when the upstream port refuses the connection', () =>
    provided(
      Effect.gen(function* () {
        const { client } = yield* harness({ down: true })
        const refused = yield* Effect.flip(client.request({ method: 'GET', path: '/hello', headers: {} }))
        assert.strictEqual(refused._tag, 'PortalStreamRefused')
        assert.include(refused.reason, 'unreachable')

        // A second request still works on the same channel: a reset ends one stream, not the mux.
        const again = yield* Effect.flip(client.request({ method: 'GET', path: '/hello', headers: {} }))
        assert.strictEqual(again._tag, 'PortalStreamRefused')
      }),
    ),
  )
})
