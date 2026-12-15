import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { layerStaticTokens } from '@notrecode/transport'
import type { HttpMountEntry, MountedRoute } from '@notrecode/transport/http-mount'
import { Effect, Layer, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from 'effect/http'
import { cacheGet, cachePlugin } from '../src/index.ts'
import { httpMount } from '../src/http-mount.ts'
import { database } from './harness.ts'

/**
 * `GET`/`HEAD`/`PUT /v8/artifacts/:key` served by the cache plugin's own mount, the way a fleet machine with no R2
 * credentials reads a pass another machine earned: the same wire API the R2 Worker answers, so the one `tooling/cache`
 * client speaks to both. The tokens are the split the plan asks for: a read is open unless a read token is configured,
 * and a write needs a cache write token of the installation's own, never the owner credential.
 */

const ownerToken = 'owner-token-8a3f'
const writeToken = 'writer-token-6d90'
const readToken = 'reader-token-2b7c'
const key = 'c'.repeat(64)

/** The entry `tooling/cache/store.ts` writes: the document a signature covers, stored and served byte for byte. */
const entry = JSON.stringify({ version: 1, key, task: 'typecheck', ok: true, millis: 1200, at: '2026-11-29T00:00:00.000Z', log: 'passed' })

const secrets = new Map([
  ['ALICE', ownerToken],
  ['SERVER_OWNER', ownerToken],
  ['CACHE_WRITE', writeToken],
  ['CACHE_READ', readToken],
])

const resolveSecret = (reference: string) => Effect.succeed(secrets.get(reference.replace(/^secret:/u, '')))

const routeFor = (kernel: KernelShape, entry: HttpMountEntry | undefined) =>
  httpMount({
    kernel,
    prefix: '/v8/artifacts/',
    entry,
    participant: { id: 'alice', kind: 'human' },
    authenticate: layerStaticTokens(new Map()),
    resolveSecret,
  })

/** Serves the plugin's mounted route on a loopback test server and hands its base URL to the caller. */
const withMounted = <A, E, R>(kernel: KernelShape, entry: HttpMountEntry, use: (url: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const route: MountedRoute | undefined = yield* routeFor(kernel, entry)
    if (route === undefined) return yield* Effect.die(new Error('expected the cache route to be mounted'))
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const url = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(route.app)
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return yield* use(url)
  })

const call = (options: { readonly url: string; readonly method: 'GET' | 'HEAD' | 'PUT'; readonly token?: string; readonly body?: string }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const base = HttpClientRequest.make(options.method)(`${options.url}/v8/artifacts/${key}`)
    const withBody = options.body === undefined ? base : HttpClientRequest.bodyText(base, options.body, 'application/json')
    const request = options.token === undefined ? withBody : HttpClientRequest.setHeader(withBody, 'authorization', `Bearer ${options.token}`)
    const response = yield* client.execute(request)

    return { status: response.status, body: yield* response.text }
  }).pipe(Effect.orDie)

describe('the fleet cache over the mounted route', () => {
  it.layer(Layer.mergeAll(FetchHttpClient.layer, NodeServices.layer), { excludeTestServices: true })(it => {
    it.effect(
      'refuses every write, the owner credential included, until a cache write token is configured',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const kernel = yield* makeKernel([cachePlugin()])
            yield* withMounted(kernel, { enabled: true }, url =>
              Effect.gen(function* () {
                assert.deepStrictEqual(yield* call({ url, method: 'GET' }), {
                  status: 404,
                  body: '{"error":"no cached entry for this key; run the task to earn one"}',
                })
                // The owner credential is not a cache write token: an installation with no `cache.writeToken` refuses
                // writes and names the two commands that give a writer a key of its own.
                const owner = yield* call({ url, method: 'PUT', token: ownerToken, body: entry })
                assert.strictEqual(owner.status, 500, 'the owner token does not write to the cache')
                assert.include(owner.body, 'notre secrets set CACHE_WRITE_TOKEN', 'the refusal names the command that issues a key')
                assert.include(owner.body, "notre config set cache.writeToken 'secret:CACHE_WRITE_TOKEN'", 'and the one that points the cache at it')
                const anonymous = yield* call({ url, method: 'PUT', body: entry })
                assert.strictEqual(anonymous.status, 500, 'nor does an anonymous writer')
                assert.isNull(yield* kernel.invoke(cacheGet, { key }), 'and nothing was stored by the refused writes')
              }),
            )
          }).pipe(Effect.provide(database)),
        ),
      60_000,
    )

    it.effect(
      'serves a PUT entry back on GET and HEAD once a writer key is configured, and 404s a miss',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const kernel = yield* makeKernel([cachePlugin()])
            yield* withMounted(kernel, { enabled: true, config: { writeToken: 'secret:CACHE_WRITE' } }, url =>
              Effect.gen(function* () {
                const anonymous = yield* call({ url, method: 'PUT', body: entry })
                assert.strictEqual(anonymous.status, 401, 'a write needs the configured writer key')
                const wrong = yield* call({ url, method: 'PUT', token: readToken, body: entry })
                assert.strictEqual(wrong.status, 401)
                const owner = yield* call({ url, method: 'PUT', token: ownerToken, body: entry })
                assert.strictEqual(owner.status, 401, 'the owner credential is not the writer key')
                const written = yield* call({ url, method: 'PUT', token: writeToken, body: entry })
                assert.deepStrictEqual(written, { status: 200, body: `{"key":"${key}"}` })
                const read = yield* call({ url, method: 'GET' })
                assert.deepStrictEqual(read, { status: 200, body: entry }, 'the document is served byte for byte: a signature covers it')
                const head = yield* call({ url, method: 'HEAD' })
                assert.strictEqual(head.status, 200)
                assert.strictEqual(head.body, '', 'HEAD answers metadata only')
                // The bytes a client parses are the writer's own JSON, not a re-encoding.
                assert.deepStrictEqual(JSON.parse(read.body), JSON.parse(entry))
                const stats = yield* Schema.decodeUnknownEffect(Schema.Struct({ entries: Schema.Number }))(yield* kernel.invokeEncoded('cache.stats', {}))
                assert.strictEqual(stats.entries, 1)
              }),
            )
          }).pipe(Effect.provide(database)),
        ),
      60_000,
    )

    it.effect(
      'closes reads with a configured read token, lets a writer read back, and mounts no route when the entry is off',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const kernel = yield* makeKernel([cachePlugin()])
            yield* withMounted(kernel, { enabled: true, config: { readToken: 'secret:CACHE_READ', writeToken: 'secret:CACHE_WRITE' } }, url =>
              Effect.gen(function* () {
                yield* call({ url, method: 'PUT', token: writeToken, body: entry })
                assert.strictEqual((yield* call({ url, method: 'GET' })).status, 401, 'a configured read token closes reads')
                assert.strictEqual((yield* call({ url, method: 'GET', token: readToken })).status, 200)
                assert.strictEqual((yield* call({ url, method: 'GET', token: writeToken })).status, 200, 'a writer reads back what it wrote')
              }),
            )
            assert.isUndefined(yield* routeFor(kernel, { enabled: false }), 'the entry off mounts no route')
          }).pipe(Effect.provide(database)),
        ),
      60_000,
    )

    it.effect(
      'mounts no cache route when the entry is off',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            assert.isUndefined(yield* routeFor(yield* makeKernel([cachePlugin()]), { enabled: false }), 'the entry off mounts no cache route')
            assert.isUndefined(yield* routeFor(yield* makeKernel([cachePlugin()]), undefined), 'no settings mounts no cache route')
          }).pipe(Effect.provide(database)),
        ),
      60_000,
    )
  })
})
