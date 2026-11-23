import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { makeKernel } from '@maocode/kernel'
import { notesPlugin } from '../src/contracts.ts'
import { gatewayHandler, serveHttp } from '../src/http-gateway.ts'
import { pyTextPlugin } from '../src/python-plugins.ts'
import { runPython } from './python.ts'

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

describe('Python client over HTTP, driven by the manifest', () => {
  it.live('a Python process discovers, validates and calls operations implemented in TS and in another Python process', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([notesPlugin, pyTextPlugin()])
        const server = yield* serveHttp(gatewayHandler(kernel))
        const stdout = yield* runPython({ args: ['client_demo.py', server.url, '200'] })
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
        console.log(`python -> http -> kernel -> python stdio: ${report.latency.perCallUs} us/call over ${report.latency.calls} calls`)
      }),
    ),
  )

  it.live('the gateway serves the registered contracts and refuses unknown or streaming operations', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([notesPlugin])
        const server = yield* serveHttp(gatewayHandler(kernel))
        const response = yield* Effect.promise(() => fetch(`${server.url}/manifest`).then(result => result.json()))
        const manifest = Schema.decodeUnknownSync(
          Schema.Struct({ manifestVersion: Schema.Literal(1), operations: Schema.Array(Schema.Struct({ id: Schema.String })) }),
        )(response)
        assert.strictEqual(manifest.operations.length, 4)
        const notFound = yield* Effect.promise(() => fetch(`${server.url}/operations/nope`, { method: 'POST', body: '{}' }))
        assert.strictEqual(notFound.status, 404)
        const streaming = yield* Effect.promise(() => fetch(`${server.url}/operations/notes.watch`, { method: 'POST', body: '{}' }))
        assert.strictEqual(streaming.status, 501)
      }),
    ),
  )
})
