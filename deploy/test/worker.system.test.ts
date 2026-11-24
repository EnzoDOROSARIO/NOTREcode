import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Thread } from '@maocode/threads/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { unstable_startWorker } from 'wrangler'
import { ensureWorker } from '../src/build-worker.ts'
import { ProbeResult } from '../src/kernel-probe.ts'

const decodeThread = Schema.decodeUnknownEffect(Thread)
const decodeThreads = (json: unknown) => Effect.map(Schema.decodeUnknownEffect(Schema.Struct({ threads: Schema.Array(Thread) }))(json), page => page.threads)
const decodeProbe = Schema.decodeUnknownEffect(Schema.Array(ProbeResult))

/** The token `wrangler.jsonc` binds, so the local workerd run authenticates like a deployed secret binding would. */
const token = 'local-test-token'

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

/** Starts the prebuilt bundle in local workerd (Miniflare) with Durable Object SQLite persisted to `persist`. */
const withWorkerd = <A, E>(options: { readonly config: string; readonly persist: string }, use: (worker: DevWorker) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const worker = await unstable_startWorker({
        config: options.config,
        dev: { server: { port: 0 }, inspector: false, persist: options.persist, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
      })
      await worker.ready
      return worker
    }),
    use,
    worker => Effect.promise(() => worker.dispose()),
  )

type JsonBody = Schema.Json

const call = (worker: DevWorker, path: string, body: JsonBody, options: { readonly installation?: string; readonly authorization?: string } = {}) =>
  Effect.promise(async () => {
    const headers = new Headers({ 'content-type': 'application/json', 'x-maocode-installation': options.installation ?? 'default' })
    if (options.authorization !== undefined) headers.set('authorization', options.authorization)
    const response = await worker.fetch(`http://maocode.local${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    return { status: response.status, json: await response.json() }
  })

/** `GET /probe`, mounted only because `wrangler.jsonc` sets MAOCODE_PROBE=1. */
const probe = (worker: DevWorker) =>
  Effect.promise(async () => {
    const response = await worker.fetch('http://maocode.local/probe')
    return { status: response.status, json: await response.json() }
  })

describe('Cloudflare profile: Worker + Durable Object SQLite in workerd', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'bundles for workerd without node: or cloudflare: imports, serves threads over authenticated HTTP, persists across restarts',
      () =>
        Effect.gen(function* () {
          // Reuses dist/worker.js when none of its input modules changed since it was built; any edit rebuilds it.
          const bundle = yield* Effect.promise(() => ensureWorker({ minify: true }))
          const fs = yield* FileSystem.FileSystem
          const source = yield* fs.readFileString(bundle.path)
          assert.notMatch(source, /["'](node|cloudflare):/, 'the workerd bundle imports nothing from node: or cloudflare:')
          const path = yield* Path.Path
          const config = path.join(yield* path.fromFileUrl(new URL('..', import.meta.url)), 'wrangler.jsonc')
          const persist = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-workerd-' })

          const created = yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const refused = yield* call(worker, '/invoke/threads.create', { title: 'Fix login' })
              assert.strictEqual(refused.status, 401, 'no bearer token')
              const guessed = yield* call(worker, '/invoke/threads.create', { title: 'Fix login' }, { authorization: 'Bearer guess' })
              assert.strictEqual(guessed.status, 401, 'unknown bearer token')

              const first = yield* call(worker, '/invoke/threads.create', { title: 'Fix login', project: 'p1' }, { authorization: `Bearer ${token}` })
              assert.strictEqual(first.status, 200)
              assert.deepInclude(first.json, { title: 'Fix login', project: 'p1', createdBy: { id: 'local-test', kind: 'service', installation: null } })
              const invalid = yield* call(worker, '/invoke/threads.create', { title: 42 }, { authorization: `Bearer ${token}` })
              assert.strictEqual(invalid.status, 400)
              assert.deepInclude(invalid.json, { _tag: 'InvalidInput', operationId: 'threads.create' })

              const hidden = yield* call(worker, '/invoke/messages.send', { thread: 'x', parts: [] }, { authorization: `Bearer ${token}` })
              assert.strictEqual(hidden.status, 403, 'only the allow-listed operations are exposed')

              const other = yield* call(
                worker,
                '/invoke/threads.create',
                { title: 'Elsewhere', project: 'p1' },
                { authorization: `Bearer ${token}`, installation: 'other-installation' },
              )
              assert.strictEqual(other.status, 200)
              const listed = yield* call(worker, '/invoke/threads.list', { project: 'p1' }, { authorization: `Bearer ${token}` })
              assert.deepStrictEqual(yield* decodeThreads(listed.json), [yield* decodeThread(first.json)], 'installations are isolated')
              return yield* decodeThread(first.json)
            }),
          )

          const afterRestart = yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const listed = yield* call(worker, '/invoke/threads.list', { project: 'p1' }, { authorization: `Bearer ${token}` })
              const health = yield* Effect.promise(async () => {
                const response = await worker.fetch('http://maocode.local/health')
                return { status: response.status, json: await response.json() }
              })
              assert.deepStrictEqual(health, { status: 200, json: { status: 'ok' } }, 'the same /health body as the VPS (the transport answers it)')
              const kernel = yield* probe(worker)
              assert.strictEqual(kernel.status, 200)
              const results = yield* decodeProbe(kernel.json)
              for (const result of results) assert.isTrue(result.ok, `${result.name}: ${result.detail}`)
              assert.lengthOf(results, 6)
              return yield* decodeThreads(listed.json)
            }),
          )
          assert.deepStrictEqual(afterRestart, [created], 'Durable Object SQLite survives a workerd restart')
        }),
      // Justified: two workerd boots (the restart is the persistence claim) plus a first request per boot that initialises
      // the Durable Object and its migrations, the kernel probe (timers and a subscription restart), and a rebuild when
      // the bundle is stale.
      10_000,
    )
  })
})
