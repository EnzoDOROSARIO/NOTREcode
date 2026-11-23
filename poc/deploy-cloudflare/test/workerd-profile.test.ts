import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { unstable_startWorker } from 'wrangler'
import { ensureWorker } from '../src/build-worker.ts'
import { ProbeResult } from '../src/kernel-probe.ts'
import { Thread } from '../src/threads-contract.ts'

const decodeThread = Schema.decodeUnknownEffect(Thread)
const decodeThreads = Schema.decodeUnknownEffect(Schema.Array(Thread))
const decodeProbe = Schema.decodeUnknownEffect(Schema.Array(ProbeResult))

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

type JsonBody = Readonly<Record<string, string | number>>

const call = (worker: DevWorker, path: string, body?: JsonBody, installation = 'default') =>
  Effect.promise(async () => {
    const headers = { 'content-type': 'application/json', 'x-maocode-installation': installation }
    const init = body === undefined ? { method: 'GET', headers } : { method: 'POST', headers, body: JSON.stringify(body) }
    const response = await worker.fetch(`http://maocode.local${path}`, init)
    return { status: response.status, json: await response.json() }
  })

describe('Cloudflare profile: Worker + Durable Object SQLite in workerd', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'bundles for workerd, serves threads.create/list over HTTP, persists DO SQLite across restarts, isolates installations',
      () =>
        Effect.gen(function* () {
          // Reuses dist/worker.js when none of its input modules changed since it was built; any edit rebuilds it.
          const bundle = yield* Effect.promise(() => ensureWorker({ minify: true }))
          const fs = yield* FileSystem.FileSystem
          assert.notMatch(yield* fs.readFileString(bundle.path), /["'](node|cloudflare):/, 'the bundle imports nothing from node: or cloudflare:')
          const path = yield* Path.Path
          const config = path.join(yield* path.fromFileUrl(new URL('..', import.meta.url)), 'wrangler.jsonc')
          const persist = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-workerd-' })

          const created = yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const first = yield* call(worker, '/invoke/threads.create', { title: 'Fix login', project: 'p1' })
              assert.strictEqual(first.status, 200)
              yield* call(worker, '/invoke/threads.create', { title: 'Other', project: 'p2' })
              yield* call(worker, '/invoke/threads.create', { title: 'Elsewhere', project: 'p1' }, 'other-installation')
              const invalid = yield* call(worker, '/invoke/threads.create', { title: 42 })
              assert.strictEqual(invalid.status, 400)
              return yield* decodeThread(first.json)
            }),
          )

          const listed = yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const response = yield* call(worker, '/invoke/threads.list', { project: 'p1' })
              const probe = yield* call(worker, '/__probe')
              return { threads: yield* decodeThreads(response.json), probe: yield* decodeProbe(probe.json) }
            }),
          )
          assert.deepStrictEqual(listed.threads, [created])
          for (const result of listed.probe) assert.isTrue(result.ok, `${result.name}: ${result.detail}`)
          assert.strictEqual(listed.probe.length, 6)
        }),
      // Justified: two workerd boots (the restart is the persistence claim) and a first request per boot that initialises the DO;
      // ~0.6 s at load average 15, plus a ~0.1 s rebuild when an input changed.
      5_000,
    )
  })
})
