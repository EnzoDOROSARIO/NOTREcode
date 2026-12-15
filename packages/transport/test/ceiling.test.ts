import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { OperationDenied } from '@notrecode/kernel/errors'
import { CallerGrant } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Layer, Schema, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { Socket } from 'effect/socket'
import { connect } from '../src/client.ts'
import { type Authenticated, type Exposure, layerStaticTokens, serve, supportedProtocol, Unauthenticated } from '../src/index.ts'
import { decodeServerFrame, encodeClientFrame } from '../src/protocol.ts'

const threadsGet = defineOperation({
  id: 'threads.get',
  kind: 'query',
  input: Schema.Struct({ thread: Schema.String }),
  output: Schema.Struct({ thread: Schema.String }),
})

const threadsList = defineOperation({
  id: 'threads.list',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Struct({ threads: Schema.Array(Schema.String) }),
})

const threadsWatch = defineOperation({
  id: 'threads.watch',
  kind: 'subscription',
  input: Schema.Struct({}),
  output: Schema.Struct({ thread: Schema.String }),
})

/** Reports the kernel's `CallerGrant` as the transport provided it: null when the caller is unrestricted. */
const callerGrant = defineOperation({
  id: 'test.callerGrant',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Struct({ ids: Schema.NullOr(Schema.Array(Schema.String)) }),
})

const plugin = definePlugin({
  id: 'ceiling-fixtures',
  version: '1.0.0',
  operations: [threadsGet, threadsList, threadsWatch, callerGrant],
  setup: Effect.succeed([
    contribute(threadsGet).impl({ name: 'impl', run: input => Effect.succeed({ thread: input.thread }) }),
    contribute(threadsList).impl({ name: 'impl', run: () => Effect.succeed({ threads: ['t1', 't2'] }) }),
    contribute(threadsWatch).impl({ name: 'impl', run: () => Stream.make({ thread: 't1' }) }),
    contribute(callerGrant).impl({
      name: 'impl',
      run: () => Effect.map(CallerGrant, ids => ({ ids: ids === undefined ? null : [...ids].sort() })),
    }),
  ]),
})

const open: Exposure = ['threads.get', 'threads.list', 'threads.watch', 'test.callerGrant']

const owner: Authenticated = { participant: { id: 'owner', kind: 'human' }, scope: {} }
const guest: Authenticated = { participant: { id: 'guest:inv_a:1', kind: 'human' }, scope: {}, ceiling: new Set(['threads.get', 'test.callerGrant']) }
const paired: Authenticated = {
  participant: { id: 'phone', kind: 'human' },
  scope: {},
  granted: new Set(['threads.get', 'threads.list', 'test.callerGrant']),
}
const scoped: Authenticated = {
  participant: { id: 'scoped', kind: 'human' },
  scope: {},
  granted: new Set(['threads.get', 'threads.list', 'test.callerGrant']),
  ceiling: new Set(['threads.get', 'test.callerGrant']),
}

/** A browser session the owner revoked: its resolver answers Unauthenticated on every call after the handshake. */
const revoked: Authenticated = {
  participant: { id: 'revoked', kind: 'human' },
  scope: {},
  recheck: Effect.fail(new Unauthenticated({ reason: 'this browser session was revoked or expired; sign in again' })),
}

const tokens = new Map([
  ['owner-token', owner],
  ['guest-token', guest],
  ['paired-token', paired],
  ['scoped-token', scoped],
  ['revoked-token', revoked],
])

const serveKernel = (options: { readonly kernel: KernelShape; readonly expose?: Exposure }) =>
  serve({ expose: options.expose ?? open }).pipe(Effect.provideService(Kernel, options.kernel), Effect.provide(layerStaticTokens(tokens)))

const start = () =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([plugin])
    const server = yield* serveKernel({ kernel })

    return { kernel, server }
  })

const post = (options: { readonly url: string; readonly operation: string; readonly body: unknown; readonly token: string }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.post(`${options.url}/invoke/${options.operation}`).pipe(
      HttpClientRequest.bodyText(JSON.stringify(options.body), 'application/json'),
      HttpClientRequest.setHeader('authorization', `Bearer ${options.token}`),
    )
    const response = yield* client.execute(request)

    return { status: response.status, body: yield* response.json }
  }).pipe(Effect.orDie)

/** The contracts a Hello carries: only what this token may call, its exposure and its own ceiling together. */
const welcomeContracts = (url: string, token: string) =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(url)
    const pull = yield* Socket.readerString(socket)
    const writer = yield* socket.writer
    yield* writer.write(encodeClientFrame({ _tag: 'Hello', token, protocol: supportedProtocol }))
    const [first] = yield* pull
    const frame = yield* decodeServerFrame(first)

    return frame._tag === 'Welcome' ? frame.contracts : undefined
  }).pipe(Effect.scoped)

describe('a credential ceiling', () => {
  it.layer(Layer.mergeAll(NodeSocket.layerWebSocketConstructor, FetchHttpClient.layer), { excludeTestServices: true })(it => {
    it.effect('refuses an exposed operation outside it, with the same words as an unexposed one, over WebSocket and HTTP', () =>
      Effect.gen(function* () {
        const installation = yield* start()
        const client = yield* connect(installation.server.wsUrl, { token: 'guest-token' })
        const denied = yield* Effect.flip(client.invoke(threadsList, {}))
        assert.instanceOf(denied, OperationDenied)
        assert.include(denied.reason, 'not exposed')
        assert.strictEqual((yield* client.invoke(threadsGet, { thread: 't1' })).thread, 't1')

        // The same operation id, refused by exposure instead of by the ceiling: byte for byte the same answer, so a
        // caller cannot probe which operations the server serves and which its own credential was never given.
        const closed = yield* serveKernel({ kernel: installation.kernel, expose: ['threads.get'] })
        const unexposed = yield* Effect.flip((yield* connect(closed.wsUrl, { token: 'guest-token' })).invoke(threadsList, {}))
        assert.deepStrictEqual(denied, unexposed)

        const overHttp = yield* post({ url: installation.server.url, operation: 'threads.list', body: {}, token: 'guest-token' })
        assert.strictEqual(overHttp.status, 403)
        assert.include(JSON.stringify(overHttp.body), 'threads.list is not exposed by this server')
        const allowed = yield* post({ url: installation.server.url, operation: 'threads.get', body: { thread: 't1' }, token: 'guest-token' })
        assert.deepStrictEqual(allowed, { status: 200, body: { thread: 't1' } })

        const ownerClient = yield* connect(installation.server.wsUrl, { token: 'owner-token' })
        assert.deepStrictEqual(yield* ownerClient.invoke(threadsList, {}), { threads: ['t1', 't2'] })
        assert.deepStrictEqual(yield* post({ url: installation.server.url, operation: 'threads.list', body: {}, token: 'owner-token' }), {
          status: 200,
          body: { threads: ['t1', 't2'] },
        })
      }),
    )

    // A guest's ceiling and a dead session both answer OperationDenied with the same words (no probing), so the only
    // field that tells them apart is 'by': a page signs out on 'credential', and keeps its layout on 'transport'.
    it.effect('says a credential that stopped holding apart from an unexposed operation', () =>
      Effect.gen(function* () {
        const installation = yield* start()
        const client = yield* connect(installation.server.wsUrl, { token: 'revoked-token' })
        const revokedNow = yield* Effect.flip(client.invoke(threadsGet, { thread: 't1' }))
        assert.instanceOf(revokedNow, OperationDenied)
        assert.strictEqual(revokedNow.by, 'credential')
        assert.include(revokedNow.reason, 'revoked or expired')
        assert.include(revokedNow.hint, 'ask the installation’s owner for a new one')

        // The same operation, exposed to a token whose ceiling lacks it: 'transport', never 'credential'.
        const guestClient = yield* connect(installation.server.wsUrl, { token: 'guest-token' })
        const outside = yield* Effect.flip(guestClient.invoke(threadsList, {}))
        assert.instanceOf(outside, OperationDenied)
        assert.strictEqual(outside.by, 'transport')

        const overHttp = yield* post({ url: installation.server.url, operation: 'threads.get', body: { thread: 't1' }, token: 'revoked-token' })
        assert.strictEqual(overHttp.status, 403)
        assert.strictEqual(Schema.decodeUnknownSync(Schema.Struct({ by: Schema.String }))(overHttp.body).by, 'credential')
      }),
    )

    it.effect('refuses a stream outside it before reading anything, the same way as an unexposed stream', () =>
      Effect.gen(function* () {
        const installation = yield* start()
        const client = yield* connect(installation.server.wsUrl, { token: 'guest-token' })
        const denied = yield* Effect.flip(Stream.runCollect(client.stream(threadsWatch, {})))
        assert.instanceOf(denied, OperationDenied)
        assert.include(denied.reason, 'not exposed')

        const ownerClient = yield* connect(installation.server.wsUrl, { token: 'owner-token' })
        const watched = yield* Stream.runCollect(ownerClient.stream(threadsWatch, {}))
        assert.deepStrictEqual(Array.from(watched), [{ thread: 't1' }])
      }),
    )

    it.effect('narrows the Hello contracts to what the ceiling allows, so a client never asks for the rest', () =>
      Effect.gen(function* () {
        const installation = yield* start()
        const guestContracts = yield* welcomeContracts(installation.server.wsUrl, 'guest-token')
        assert.deepStrictEqual(Object.keys(guestContracts ?? {}), ['threads.get', 'test.callerGrant'])
        const ownerContracts = yield* welcomeContracts(installation.server.wsUrl, 'owner-token')
        assert.deepStrictEqual(Object.keys(ownerContracts ?? {}), open)
      }),
    )

    it.effect('narrows the caller grant to it, and leaves a credential without one untouched', () =>
      Effect.gen(function* () {
        const installation = yield* start()
        const call = (token: string) => Effect.flatMap(connect(installation.server.wsUrl, { token }), client => client.invoke(callerGrant, {}))
        assert.deepStrictEqual(yield* call('scoped-token'), { ids: ['test.callerGrant', 'threads.get'] })
        assert.deepStrictEqual(yield* call('guest-token'), { ids: ['test.callerGrant', 'threads.get'] })
        assert.deepStrictEqual(yield* call('paired-token'), { ids: ['test.callerGrant', 'threads.get', 'threads.list'] })
        assert.deepStrictEqual(yield* call('owner-token'), { ids: null })
      }),
    )
  })
})
