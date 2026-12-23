import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { sqliteDriver } from '@notrecode/storage/platform-sqlite'
import { Cause, Context, Effect, Exit, FileSystem, Layer, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { unstable_startWorker } from 'wrangler'
import { type StorageDriver, openStorage } from '../../packages/storage/src/index.ts'
import type { StorageSettings } from '../../packages/storage/src/settings.ts'
import { type StorageCase, sqlStorageCases } from '../../packages/storage/src/testing.ts'
import { memoryDriver } from '../../packages/storage/test/memory.ts'
import { bundleWorker } from '../src/build-worker.ts'
import { CaseQuery, CaseResult } from './fixtures/storage-do/contracts.ts'

const decodeCaseResult = Schema.decodeUnknownEffect(CaseResult)

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

/** Starts the fixture bundle in local workerd (Miniflare) with Durable Object SQLite persisted to `persist`. */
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

/** One case on one in-process driver, on a database the case opens and closes: the cases assume a fresh instance. */
const runInProcess = (options: {
  readonly driver: StorageDriver
  readonly settings: StorageSettings
  readonly filename: string
  readonly storageCase: StorageCase
}) =>
  Effect.exit(
    Effect.scoped(
      Effect.gen(function* () {
        const layer = yield* openStorage({ drivers: [options.driver], settings: options.settings, filename: options.filename })
        return yield* Effect.flatMap(Layer.build(layer), context => options.storageCase.run(Context.get(context, SqlClient.SqlClient)))
      }),
    ),
  )

/** The same case on the storage one Durable Object owns; the name selects the object, so its database is fresh. */
const runInWorkerd = (worker: DevWorker, storageCase: StorageCase) =>
  Effect.promise(async () => {
    const response = await worker.fetch(`http://notrecode.local/?${CaseQuery}=${encodeURIComponent(storageCase.name)}`)
    return { status: response.status, json: await response.json() }
  }).pipe(Effect.flatMap(called => Effect.map(decodeCaseResult(called.json), result => ({ status: called.status, result }))))

/** What a failure said, so the report names the driver error rather than only the driver. */
const said = (label: string, exit: Exit.Exit<unknown, unknown>) => `${label} failed: ${Exit.isSuccess(exit) ? 'ok' : String(Cause.squash(exit.cause))}`
const observed = (label: string, exit: Exit.Exit<Schema.Json, unknown>) => {
  assert.isTrue(Exit.isSuccess(exit), said(label, exit))
  return Exit.isSuccess(exit) ? exit.value : null
}

describe('Cloudflare profile: the storage contract on Durable Object SQLite in workerd', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'observes what the Node SQLite driver and the in-memory driver observe, case for case',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-storage-do-' })
          const entry = yield* path.fromFileUrl(new URL('./fixtures/storage-do/worker.ts', import.meta.url))
          const file = path.join(directory, 'worker.js')
          const bundle = yield* bundleWorker({ entry, file, minify: true })
          // The claim is about the Durable Object client: a bundle that reached for another engine would prove nothing.
          assert.isTrue(
            bundle.moduleIds.some(id => /[/\\]@effect[/\\]sql-sqlite-do[/\\]/.test(id)),
            'the fixture bundle uses the Durable Object SQLite driver',
          )
          const config = path.join(directory, 'wrangler.json')
          yield* fs.writeFileString(
            config,
            JSON.stringify({
              name: 'notrecode-storage-do-test',
              main: 'worker.js',
              compatibility_date: '2026-11-01',
              no_bundle: true,
              durable_objects: { bindings: [{ name: 'STORAGE', class_name: 'StorageObject' }] },
              migrations: [{ tag: 'v1', new_sqlite_classes: ['StorageObject'] }],
            }),
          )

          yield* withWorkerd({ config, persist: path.join(directory, 'state') }, worker =>
            Effect.gen(function* () {
              for (const [index, storageCase] of sqlStorageCases.entries()) {
                const node = observed(
                  'sqlite',
                  yield* runInProcess({
                    driver: sqliteDriver,
                    settings: { driver: 'sqlite' },
                    filename: path.join(directory, `node-${index}.db`),
                    storageCase,
                  }),
                )
                const memory = observed(
                  'memory',
                  yield* runInProcess({
                    driver: memoryDriver,
                    settings: { driver: 'memory' },
                    filename: path.join(directory, `memory-${index}.never-written`),
                    storageCase,
                  }),
                )
                const durable = yield* runInWorkerd(worker, storageCase)
                assert.strictEqual(durable.status, 200, `${storageCase.name}: the Durable Object answered ${durable.status}`)
                const result = durable.result
                assert.isTrue(result.ok, `${storageCase.name}: the Durable Object failed it: ${result.ok ? '' : result.error}`)
                assert.deepStrictEqual(
                  result.ok ? result.observation : null,
                  node,
                  `${storageCase.name}: Durable Object SQLite and the Node SQLite driver disagree`,
                )
                assert.deepStrictEqual(node, memory, `${storageCase.name}: the Node driver and the in-memory driver disagree`)
              }
            }),
          )
        }),
      // One bundle plus a workerd boot, then a fresh Durable Object per case: each initialises its own SQLite database.
      20_000,
    )
  })
})
