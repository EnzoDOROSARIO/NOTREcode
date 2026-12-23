import { ConfigStore } from '@notrecode/runtime-contracts/services'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ArtifactStore, filesystemArtifactStore, sqliteArtifactStore } from '@notrecode/artifacts'
import { memoryTransport, sqliteTransport } from '@notrecode/events-bus'
import { ConfigStores, sqliteConfigStore } from '@notrecode/runtime'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Context, Effect, FileSystem, Layer, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  adapterFailures,
  type AdapterReport,
  artifactStoreConformance,
  busTransportConformance,
  configStoreConformance,
  runAdapterSuite,
  sqlStorageConformance,
} from '../src/adapters/index.ts'

const tempDirectory = Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.makeTempDirectoryScoped({ prefix: 'conformance-adapter-' }))
const serviceOf = <I, S, E, R>(layer: Layer.Layer<I, E, R>, tag: Context.Key<I, S>) => Effect.map(Layer.build(layer), context => Context.get(context, tag))
const memorySql = serviceOf(SqlitePlatform.node({ filename: ':memory:' }), SqlClient.SqlClient)
const fileSql = Effect.gen(function* () {
  const path = yield* Path.Path
  return yield* serviceOf(SqlitePlatform.node({ filename: path.join(yield* tempDirectory, 'db.sqlite') }), SqlClient.SqlClient)
})

const blobTable = (sql: SqlClient.SqlClient) => Effect.asVoid(sql`CREATE TABLE artifact_blobs (key TEXT PRIMARY KEY, bytes BLOB NOT NULL)`)

const assertAgree = (report: AdapterReport) => {
  assert.deepStrictEqual(adapterFailures(report), [], `${report.suite} implementations diverge`)
  assert.isAbove(report.cases.length, 3)
}

describe('adapter conformance', () => {
  it.effect('config stores: file, memory and SQLite behave the same', () =>
    Effect.gen(function* () {
      const project = yield* tempDirectory
      const report = yield* configStoreConformance({
        project,
        implementations: [
          { name: 'memory', make: ConfigStores.memory() },
          { name: 'file', make: Effect.flatMap(tempDirectory, home => ConfigStores.file({ home })) },
          {
            name: 'sqlite',
            make: Effect.flatMap(memorySql, sql => serviceOf(sqliteConfigStore, ConfigStore).pipe(Effect.provideService(SqlClient.SqlClient, sql))),
          },
        ],
      })
      assert.deepStrictEqual(report.implementations, ['memory', 'file', 'sqlite'])
      assertAgree(report)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('artifact stores: filesystem and SQLite behave the same', () =>
    Effect.gen(function* () {
      const report = yield* artifactStoreConformance({
        implementations: [
          { name: 'filesystem', make: Effect.flatMap(tempDirectory, root => serviceOf(filesystemArtifactStore({ root }), ArtifactStore)) },
          {
            name: 'sqlite',
            // The artifacts plugin applies the blob table's migration (`blobMigrations`, not exported); the store assumes it ran.
            make: Effect.flatMap(memorySql, sql =>
              Effect.andThen(
                migrate({ plugin: 'artifacts', migrations: [{ id: '001-artifact-blobs', run: blobTable(sql) }] }),
                serviceOf(sqliteArtifactStore, ArtifactStore),
              ).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
            ),
          },
        ],
      })
      assertAgree(report)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('event-bus transports: memory and SQLite behave the same, across two buses', () =>
    Effect.gen(function* () {
      const report = yield* busTransportConformance({
        implementations: [
          { name: 'memory', make: Effect.map(memoryTransport(), shared => ({ forBus: shared.forBus })) },
          {
            name: 'sqlite',
            // A 5 ms poll: the second bus follows the file the way another process would.
            make: Effect.map(fileSql, sql => ({ forBus: sqliteTransport({ pollIntervalMs: 5 }).pipe(Effect.provideService(SqlClient.SqlClient, sql)) })),
          },
        ],
      })
      assertAgree(report)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('SQL storage: a Node file database and an in-memory one behave the same', () =>
    Effect.gen(function* () {
      const report = yield* sqlStorageConformance({
        implementations: [
          { name: 'node-file', make: fileSql },
          { name: 'node-memory', make: memorySql },
        ],
      })
      assertAgree(report)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a divergent implementation is reported with what each one observed', () =>
    Effect.gen(function* () {
      const report = yield* runAdapterSuite({
        suite: 'demo',
        cases: [{ name: 'reads back', run: (store: { readonly read: Effect.Effect<number> }) => store.read }],
        implementations: [
          { name: 'right', make: Effect.succeed({ read: Effect.succeed(1) }) },
          { name: 'wrong', make: Effect.succeed({ read: Effect.succeed(2) }) },
          { name: 'broken', make: Effect.succeed({ read: Effect.die(new Error('disk gone')) }) },
        ],
      })
      assert.deepStrictEqual(adapterFailures(report), ['demo / reads back: right observed 1; wrong observed 2; broken failed: disk gone'])
    }),
  )
})
