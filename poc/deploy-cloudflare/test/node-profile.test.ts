import { assert, describe, it } from '@effect/vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect, Schema } from 'effect'
import { startNodeServer } from '../src/node-server.ts'
import { Thread } from '../src/threads-contract.ts'

const decodeThread = Schema.decodeUnknownEffect(Thread)
const decodeThreads = Schema.decodeUnknownEffect(Schema.Array(Thread))

type JsonBody = Readonly<Record<string, string | number>>

const post = (base: string, path: string, body: JsonBody) =>
  Effect.promise(async () => {
    const response = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, json: await response.json() }
  })

const withServer = <A, E>(databasePath: string, use: (base: string) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const node = startNodeServer({ databasePath, port: 0 })
      return { node, base: `http://127.0.0.1:${await node.listening}` }
    }),
    server => use(server.base),
    server => Effect.promise(() => server.node.close()),
  )

describe('VPS profile: node:sqlite + node:http', () => {
  it.live('serves threads.create and threads.list and keeps them across a restart', () =>
    Effect.gen(function* () {
      const directory = mkdtempSync(join(tmpdir(), 'maocode-node-'))
      const databasePath = join(directory, 'threads.db')
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true })))

      const created = yield* withServer(databasePath, base =>
        Effect.gen(function* () {
          const first = yield* post(base, '/invoke/threads.create', { title: 'Fix login', project: 'p1' })
          assert.strictEqual(first.status, 200)
          yield* post(base, '/invoke/threads.create', { title: 'Other', project: 'p2' })
          const invalid = yield* post(base, '/invoke/threads.create', { title: 42 })
          assert.strictEqual(invalid.status, 400)
          return yield* decodeThread(first.json)
        }),
      )

      const listed = yield* withServer(databasePath, base =>
        Effect.flatMap(post(base, '/invoke/threads.list', { project: 'p1' }), response => decodeThreads(response.json)),
      )
      assert.deepStrictEqual(listed, [created])
    }).pipe(Effect.scoped),
  )
})
