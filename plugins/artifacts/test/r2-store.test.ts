import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { adapterFailures, artifactStoreConformance } from '@maocode/conformance/adapters'
import { node } from '@maocode/storage-sqlite/node'
import { Context, Effect, Exit, Layer, Schema } from 'effect'
import { Digest, Mac, SecureRandom } from 'effect/crypto'
import { FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ArtifactStore } from '../src/blob-store.ts'
import { ArtifactsOptions } from '../src/options.ts'
import { artifactsPlugin } from '../src/plugin.ts'
import { r2ArtifactStore } from '../src/r2-store.ts'
import { signRequest } from '../src/sigv4.ts'

/** Look-alike credentials: the test server checks the signature, so nothing here is anyone's real key. */
const credentials = { accessKeyId: 'AKIDEXAMPLE-TEST', secretAccessKey: 'test-secret-access-key/not-real' }

const crypto = Layer.mergeAll(Digest.layerWebCrypto, Mac.layerWebCrypto).pipe(Layer.provide(SecureRandom.layerWebCrypto))

const services = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, crypto)

const emptySha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

const key = `sha256:${'ab'.repeat(32)}`

const FailureShape = Schema.Struct({ _tag: Schema.String, hint: Schema.String, message: Schema.String })

/** The typed failure of an exit, decoded so a test reads real fields instead of casting `unknown`. */
const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return assert.fail('expected a failure')
  const reason = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  if (reason?._tag !== 'Fail') return assert.fail('expected a typed failure')
  return Schema.decodeUnknownSync(FailureShape)(reason.error)
}

/**
 * A real S3-compatible HTTP server on a loopback socket, started by the test: objects in a Map, every request's SigV4
 * `Authorization` recomputed from the received method, path, `Host`, `X-Amz-Date` and `x-amz-content-sha256` and compared
 * with the header (a wrong signature is a 403, as R2 answers). No mock: the store under test speaks HTTP to it through
 * `HttpClient`.
 */
const s3Server = (options: { readonly accessKeyId: string; readonly secretAccessKey: string }) =>
  Effect.gen(function* () {
    const objects = new Map<string, Uint8Array>()
    const requests: Array<{ readonly method: string; readonly path: string; readonly payloadHash: string }> = []
    const context = yield* Layer.build(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer, crypto))
    const endpoint = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const host = request.headers['host'] ?? ''
          const authorization = request.headers['authorization'] ?? ''
          // The signed header list is what the client claims it signed; verify with exactly those, never with extras.
          const signedHeaderNames = /SignedHeaders=([^,]+)/u.exec(authorization)?.[1]?.split(';') ?? []
          const signedHeaders = Object.fromEntries(signedHeaderNames.map(name => [name, request.headers[name.toLowerCase()] ?? '']))
          const payloadHash = signedHeaders['x-amz-content-sha256'] ?? emptySha256
          requests.push({ method: request.method, path: request.url, payloadHash })
          const expected =
            signedHeaderNames.length === 0
              ? ''
              : yield* signRequest({
                  method: request.method,
                  url: new URL(`http://${host}${request.url}`),
                  headers: signedHeaders,
                  payloadHash,
                  region: 'auto',
                  service: 's3',
                  ...options,
                  now: new Date('2026-01-01T00:00:00Z'),
                })
          if (expected === '' || expected.headers['authorization'] !== authorization) return HttpServerResponse.text('SignatureDoesNotMatch', { status: 403 })
          if (request.method === 'PUT') {
            objects.set(request.url, new Uint8Array(yield* request.arrayBuffer))
            return HttpServerResponse.empty({ status: 200 })
          }
          if (request.method === 'DELETE') return HttpServerResponse.empty({ status: objects.delete(request.url) ? 204 : 404 })
          const bytes = objects.get(request.url)
          return bytes === undefined
            ? HttpServerResponse.text('NoSuchKey', { status: 404 })
            : HttpServerResponse.uint8Array(bytes, { contentType: 'application/octet-stream' })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))
    return { endpoint, objects, requests }
  })

const storeOf = (server: { readonly endpoint: string }, secretAccessKey: string) =>
  Layer.build(
    r2ArtifactStore({
      endpoint: server.endpoint,
      bucket: 'artifacts',
      prefix: 'test/',
      credentials: Effect.succeed({ ...credentials, secretAccessKey }),
    }),
  ).pipe(Effect.map(context => Context.get(context, ArtifactStore)))

describe('R2 artifact store', () => {
  it.live(
    'the 6-case artifact store suite passes against a real S3-compatible server it starts',
    () =>
      Effect.gen(function* () {
        const server = yield* s3Server(credentials)
        const report = yield* artifactStoreConformance({
          implementations: [{ name: 'r2', make: storeOf(server, credentials.secretAccessKey) }],
        })
        assert.deepStrictEqual(adapterFailures(report), [], `${report.suite} implementations diverge`)
        assert.strictEqual(report.cases.length, 6)
        assert.isAbove(server.objects.size, 0, 'the suite wrote through the wire')
        assert.isTrue(
          server.requests.every(request => request.payloadHash.length === 64),
          'every request signed a payload hash',
        )
      }).pipe(Effect.scoped, Effect.provide(services)),
    // A real loopback socket, several HTTP round trips per case and a WebCrypto signature each; the margin is for loaded CI.
    15_000,
  )

  it.live(
    'a wrong secret is refused by the server and surfaces as a BlobStoreFailure without leaking it',
    () =>
      Effect.gen(function* () {
        const server = yield* s3Server(credentials)
        const store = yield* storeOf(server, 'the-wrong-secret')
        const failure = yield* Effect.flip(store.write(key, Uint8Array.of(1, 2, 3)))
        assert.strictEqual(failure._tag, 'BlobStoreFailure')
        assert.strictEqual(failure.operation, 'write')
        assert.strictEqual(failure.key, key)
        assert.include(failure.message, '403')
        assert.notInclude(failure.message, 'the-wrong-secret')
        assert.notInclude(failure.message, credentials.secretAccessKey)
        assert.strictEqual(server.objects.size, 0)
      }).pipe(Effect.scoped, Effect.provide(services)),
    15_000,
  )
})

const r2Config = {
  accountId: '0123456789abcdef0123456789abcdef',
  bucket: 'artifacts',
  accessKeyId: 'secret:R2_ACCESS_KEY_ID',
  secretAccessKey: 'secret:R2_SECRET_ACCESS_KEY',
} as const

describe('R2 configuration', () => {
  it.live('a store of r2 without its settings, or without a secret resolver, fails setup with the configuration hint', () =>
    Effect.gen(function* () {
      const missing = failureOf(yield* Effect.exit(Effect.scoped(artifactsPlugin({ root: '/tmp/artifacts-r2-test', store: 'r2' }).setup)))
      assert.strictEqual(missing._tag, 'ArtifactStorageFailure')
      assert.include(missing.hint, 'plugins.builtin.artifacts.config.r2')
      assert.include(missing.hint, 'MAOCODE_SECRET_<ALIAS>')

      const noResolver = failureOf(yield* Effect.exit(Effect.scoped(artifactsPlugin({ root: '/tmp/artifacts-r2-test', store: 'r2', r2: r2Config }).setup)))
      assert.strictEqual(noResolver._tag, 'ArtifactStorageFailure')
      assert.include(noResolver.hint, 'plugins.builtin.artifacts.config.r2')
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, node({ filename: ':memory:' })))),
  )

  it.live('resolves both credentials as secret: references, and the schema refuses a raw credential', () =>
    Effect.gen(function* () {
      const refs: Array<string> = []
      const exit = yield* Effect.exit(
        Effect.scoped(
          artifactsPlugin({
            root: '/tmp/artifacts-r2-test-2',
            store: 'r2',
            r2: r2Config,
            resolveSecret: ref => {
              refs.push(ref)
              return Effect.fail({ message: 'not set in this test' })
            },
          }).setup,
        ),
      )
      assert.deepStrictEqual(refs, ['secret:R2_ACCESS_KEY_ID', 'secret:R2_SECRET_ACCESS_KEY'])
      const error = failureOf(exit)
      assert.strictEqual(error._tag, 'ArtifactStorageFailure')
      assert.include(error.hint, 'MAOCODE_SECRET_R2_ACCESS_KEY_ID')

      const raw = yield* Effect.exit(
        Schema.decodeUnknownEffect(ArtifactsOptions)({
          store: 'r2',
          r2: { ...r2Config, accessKeyId: 'the-key-itself' },
        }),
      )
      assert.isTrue(Exit.isFailure(raw), 'a raw access key id is refused: config only takes secret: references')
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, node({ filename: ':memory:' })))),
  )
})
