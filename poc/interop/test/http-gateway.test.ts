import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, Layer, Schema, Stream } from 'effect'
import { HttpBody, HttpClient, HttpClientResponse } from 'effect/http'
import { makeKernel } from '@notrecode/kernel/kernel'
import { notesPlugin } from '../src/contracts.ts'
import { serveGateway } from '../src/http-gateway.ts'
import { pyTextPlugin } from '../src/python-plugins.ts'
import { platform, pythonSpawnTimeout, runPython } from './python.ts'

// A fresh server on 127.0.0.1:0 per test, plus an HttpClient whose relative URLs target it.
const served = Layer.merge(platform, NodeHttpServer.layerTest)

const Report = Schema.Struct({
  operations: Schema.Array(Schema.String),
  created: Schema.Struct({ slug: Schema.String, tags: Schema.Array(Schema.String), words: Schema.Number }),
  listed: Schema.Array(Schema.Struct({ id: Schema.String })),
  slug: Schema.Struct({ slug: Schema.String }),
  rejectedLocally: Schema.String,
  rejectedByServer: Schema.Struct({ status: Schema.Number, error: Schema.Struct({ _tag: Schema.String }) }),
  domainError: Schema.Struct({ status: Schema.Number, error: Schema.Struct({ _tag: Schema.String, reason: Schema.String }) }),
  latency: Schema.Struct({ calls: Schema.Number, perCallUs: Schema.Number }),
})

describe.concurrent('Python client over HTTP, driven by the manifest', () => {
  it.live(
    'a Python process discovers, validates and calls operations implemented in TS and in another Python process',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // Both Python processes start together; the client waits for the URL on stdin. Latency is measured in bench.ts, not here.
          const url = yield* Deferred.make<string>()
          const client = yield* Effect.forkChild(
            runPython({ args: ['client_demo.py', '-', '1'], stdin: Stream.fromEffect(Effect.map(Deferred.await(url), value => `${value}\n`)) }),
          )
          const kernel = yield* makeKernel([notesPlugin, pyTextPlugin()])
          yield* Deferred.succeed(url, (yield* serveGateway(kernel)).url)
          const stdout = yield* Fiber.join(client)
          const report = Schema.decodeUnknownSync(Schema.fromJsonString(Report))(stdout)
          assert.deepStrictEqual(report.operations, ['notes.create', 'notes.list', 'notes.watch', 'text.slugify'])
          assert.strictEqual(report.created.slug, 'hello-world')
          assert.deepStrictEqual(report.created.tags, ['a', 'b'])
          assert.strictEqual(report.created.words, 3)
          assert.strictEqual(report.listed.length, 1)
          assert.strictEqual(report.slug.slug, 'interop-from-python')
          assert.include(report.rejectedLocally, 'shorter than 1')
          assert.strictEqual(report.rejectedByServer.status, 400)
          assert.strictEqual(report.rejectedByServer.error._tag, 'InvalidInput')
          assert.strictEqual(report.domainError.status, 422)
          assert.strictEqual(report.domainError.error._tag, 'NoteRejected')
        }),
      ).pipe(Effect.provide(served)),
    pythonSpawnTimeout,
  )

  it.live('the gateway serves the registered contracts and refuses unknown or streaming operations', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([notesPlugin])
        yield* serveGateway(kernel)
        const client = yield* HttpClient.HttpClient
        const manifest = yield* client
          .get('/manifest')
          .pipe(
            Effect.flatMap(
              HttpClientResponse.schemaBodyJson(
                Schema.Struct({ manifestVersion: Schema.Literal(1), operations: Schema.Array(Schema.Struct({ id: Schema.String })) }),
              ),
            ),
          )
        assert.strictEqual(manifest.operations.length, 4)
        const notFound = yield* client.post('/operations/nope', { body: HttpBody.text('{}') })
        assert.strictEqual(notFound.status, 404)
        const streaming = yield* client.post('/operations/notes.watch', { body: HttpBody.text('{}') })
        assert.strictEqual(streaming.status, 501)
      }),
    ).pipe(Effect.provide(served)),
  )
})
