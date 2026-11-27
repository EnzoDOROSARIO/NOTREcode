import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { adapterFailures, artifactStoreConformance } from '@maocode/conformance/adapters'
import { node } from '@maocode/storage-sqlite/node'
import { Context, Effect, Exit, Layer, Schema } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { ArtifactStore } from '../src/blob-store.ts'
import { ArtifactsOptions } from '../src/options.ts'
import { artifactsPlugin } from '../src/plugin.ts'
import { r2ArtifactStore } from '../src/r2-store.ts'
import { testCredentials as credentials, testCrypto as crypto, s3Server } from './s3-server.ts'

const services = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, crypto)

const key = `sha256:${'ab'.repeat(32)}`

const FailureShape = Schema.Struct({ _tag: Schema.String, hint: Schema.String, message: Schema.String })

/** The typed failure of an exit, decoded so a test reads real fields instead of casting `unknown`. */
const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return assert.fail('expected a failure')
  const reason = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  if (reason?._tag !== 'Fail') return assert.fail('expected a typed failure')
  return Schema.decodeUnknownSync(FailureShape)(reason.error)
}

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
