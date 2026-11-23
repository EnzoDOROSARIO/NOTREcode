import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Context, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from 'effect/http'
import { nodeServerLayer } from '../src/node-server.ts'
import { Thread } from '../src/threads-contract.ts'

const decodeThread = Schema.decodeUnknownEffect(Thread)
const decodeThreads = Schema.decodeUnknownEffect(Schema.Array(Thread))

type JsonBody = Readonly<Record<string, string | number>>

const post = (base: string, path: string, body: JsonBody) =>
  Effect.gen(function* () {
    const response = yield* HttpClient.execute(HttpClientRequest.post(`${base}${path}`).pipe(HttpClientRequest.bodyJsonUnsafe(body)))
    return { status: response.status, json: yield* response.json }
  })

/** Starts the VPS profile on a free port for `use`, then closes the server and the database, as a restart would. */
const withServer = <A, E, R>(databasePath: string, use: (base: string) => Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const services = yield* Layer.build(nodeServerLayer({ databasePath, port: 0 }))
      const address = Context.get(services, HttpServer.HttpServer).address
      if (address._tag === 'UnixPathAddress') return yield* Effect.die(new Error('expected a TCP address'))
      return yield* use(`http://127.0.0.1:${address.port}`)
    }),
  )

describe('VPS profile: @effect/sql-sqlite-node + NodeHttpServer', () => {
  it.layer(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer), { excludeTestServices: true })(it => {
    it.effect('serves threads.create and threads.list and keeps them across a restart', () =>
      Effect.gen(function* () {
        const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({ prefix: 'maocode-node-' })
        const databasePath = (yield* Path.Path).join(directory, 'threads.db')

        const created = yield* withServer(databasePath, base =>
          Effect.gen(function* () {
            const first = yield* post(base, '/invoke/threads.create', { title: 'Fix login', project: 'p1' })
            assert.strictEqual(first.status, 200)
            yield* post(base, '/invoke/threads.create', { title: 'Other', project: 'p2' })
            const invalid = yield* post(base, '/invoke/threads.create', { title: 42 })
            assert.strictEqual(invalid.status, 400)
            assert.deepInclude(invalid.json, { _tag: 'InvalidInput', operationId: 'threads.create' })
            const unknown = yield* post(base, '/invoke/threads.nope', {})
            assert.strictEqual(unknown.status, 404)
            assert.deepInclude(unknown.json, { _tag: 'ResolutionError', kind: 'UnknownOperation' })
            return yield* decodeThread(first.json)
          }),
        )

        const listed = yield* withServer(databasePath, base =>
          Effect.flatMap(post(base, '/invoke/threads.list', { project: 'p1' }), response => decodeThreads(response.json)),
        )
        assert.deepStrictEqual(listed, [created])
      }),
    )
  })
})
