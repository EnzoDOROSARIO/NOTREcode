import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Context, type Duration, Effect, Exit, FileSystem, Layer, Logger, Path, Ref, Schedule, Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { SqlClient } from 'effect/sql'
import { runLogCopier } from '../src/log-copier.ts'
import { SqlitePlatform } from '../src/platform-sqlite.ts'
import { StatementCounts } from '../src/statement-counts.ts'

interface Log {
  readonly log: number
  readonly checkpointed: number
}

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-log-copy-' }), 'store.sqlite')
})

const open = (filename: string, options: { readonly copyLogEvery?: Duration.Input; readonly besideServer?: Effect.Effect<boolean> } = {}) =>
  Effect.map(Layer.build(SqlitePlatform.node({ filename, copyLogEvery: '10 millis', logCopy: 'thread', ...options })), context =>
    Context.get(context, SqlClient.SqlClient),
  )

/** The copies run on the real clock, so a test asks again until they did; without them it times out. */
const until = <A, E, R>(read: Effect.Effect<A, E, R>, holds: (value: A) => boolean) =>
  read.pipe(Effect.filterOrFail(holds), Effect.retry({ schedule: Schedule.spaced('5 millis') }), TestClock.withLive)

const ownLimit = (sql: SqlClient.SqlClient) =>
  Effect.map(sql<{ readonly wal_autocheckpoint: number }>`PRAGMA wal_autocheckpoint`, ([row]) => row?.wal_autocheckpoint)
const log = (sql: SqlClient.SqlClient) => Effect.map(sql<Log>`PRAGMA wal_checkpoint(NOOP)`, ([row]) => row)

const copied = (now: Log | undefined) => now !== undefined && now.log > 0 && now.checkpointed === now.log
/** How often the connection itself copied since it is counted. */
const ownCopies = (sql: SqlClient.SqlClient) =>
  (StatementCounts.read(sql)?.statements ?? []).filter(each => each.statement === 'PRAGMA wal_checkpoint(PASSIVE)').reduce((sum, each) => sum + each.calls, 0)
const makeCounter = (sql: SqlClient.SqlClient) => sql`CREATE TABLE counter (id INTEGER PRIMARY KEY, body BLOB NOT NULL)`
const addPage = (sql: SqlClient.SqlClient) => sql`INSERT INTO counter (body) VALUES (randomblob(3000))`

describe('the log copied on a thread of its own', () => {
  it.effect('reaches the database file while the server itself copies nothing, by time or by size', () =>
    Effect.gen(function* () {
      const sql = yield* open(yield* scratch)
      yield* StatementCounts.start(sql)
      yield* makeCounter(sql)
      yield* until(ownLimit(sql), limit => limit === 0)
      yield* addPage(sql)
      yield* until(log(sql), copied)
      assert.strictEqual(ownCopies(sql), 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('is copied by the server again when the thread cannot go on, and a file that is gone is not made again', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const filename = yield* scratch
      // Long enough for the file to be gone before the thread looks for it.
      const sql = yield* open(filename, { copyLogEvery: '1 second' })
      yield* StatementCounts.start(sql)
      yield* makeCounter(sql)
      yield* fs.remove(filename)
      yield* until(
        Effect.sync(() => ownCopies(sql)),
        copies => copies > 0,
      )
      assert.strictEqual(yield* ownLimit(sql), 8_000)
      assert.isFalse(yield* fs.exists(filename))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('is copied by the server in time when the thread cannot even be started', () =>
    Effect.gen(function* () {
      const threads = process.getBuiltinModule('node:worker_threads')
      const { syncBuiltinESMExports } = process.getBuiltinModule('node:module')
      const real = threads.Worker
      const put = (worker: typeof real) =>
        Effect.sync(() => {
          threads.Worker = worker
          syncBuiltinESMExports()
        })
      yield* Effect.acquireRelease(
        put(
          class extends real {
            constructor(...given: ConstructorParameters<typeof real>) {
              super(...given)
              void this.terminate()
              throw new Error('no thread can be started')
            }
          },
        ),
        () => put(real),
      )
      const sql = yield* open(yield* scratch)
      yield* StatementCounts.start(sql)
      yield* makeCounter(sql)
      yield* until(
        Effect.sync(() => ownCopies(sql)),
        copies => copies > 1,
      )
      assert.strictEqual(yield* ownLimit(sql), 8_000)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('stays with the thread while a long read holds it back, with one warning, and is copied once that read ends', () =>
    Effect.gen(function* () {
      const filename = yield* scratch
      const said: Array<string> = []
      const quiet = yield* open(filename, { copyLogEvery: '1 hour' })
      yield* makeCounter(quiet)
      const ended = yield* Ref.make<string | undefined>(undefined)
      yield* runLogCopier({ filename, every: '5 millis', pagesTooLong: 20, onReady: Effect.void }).pipe(
        Effect.flatMap(why => Ref.set(ended, why)),
        Effect.provide(Logger.layer([Logger.make(({ logLevel, message }) => (logLevel === 'Warn' ? said.push(String(message)) : undefined))])),
        TestClock.withLive,
        Effect.forkScoped,
      )
      const reading = yield* Scope.make()
      const reader = yield* Effect.map(Layer.build(SqlitePlatform.node({ filename, readonly: true })), context =>
        Context.get(context, SqlClient.SqlClient),
      ).pipe(Scope.provide(reading))
      yield* reader.reserve.pipe(
        Effect.tap(connection => connection.executeUnprepared('BEGIN', [], undefined)),
        Effect.tap(connection => connection.executeUnprepared('SELECT count(*) FROM counter', [], undefined)),
        Scope.provide(reading),
      )
      yield* Effect.forEach(Array.from({ length: 60 }), () => addPage(quiet), { discard: true })
      yield* until(
        Effect.sync(() => said.length),
        lines => lines > 0,
      )
      assert.include(said[0], 'a read that stays open holds it back')
      const [size] = yield* quiet<{ page_size: number }>`PRAGMA page_size`
      const [, long = '', pages = ''] = /log is ([\d.]+) MB long \((\d+) pages\)/.exec(said[0] ?? '') ?? []
      assert.isAtLeast(Number(pages), 20)
      assert.strictEqual(long, ((Number(pages) * (size?.page_size ?? 0)) / 1024 / 1024).toFixed(1), 'the size is said in MB too')
      const held = yield* log(quiet)
      assert.isBelow(held?.checkpointed ?? 0, held?.log ?? 0)
      yield* Scope.close(reading, Exit.void)
      yield* until(log(quiet), copied)
      assert.strictEqual(yield* Ref.get(ended), undefined, 'the thread is still the one that copies')
      assert.lengthOf(said, 1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('works for two servers on one file at once, as in a handover: neither takes the other for a failure', () =>
    Effect.gen(function* () {
      const filename = yield* scratch
      const older = yield* open(filename, { copyLogEvery: '1 millis' })
      yield* makeCounter(older)
      const newer = yield* open(filename, { copyLogEvery: '1 millis' })
      yield* Effect.all([until(ownLimit(older), limit => limit === 0), until(ownLimit(newer), limit => limit === 0)])
      yield* Effect.forEach(Array.from({ length: 1_000 }), (_, index) => Effect.andThen(addPage(index % 2 === 0 ? older : newer), Effect.yieldNow), {
        discard: true,
      })
      yield* until(log(older), copied)
      assert.deepStrictEqual([yield* ownLimit(older), yield* ownLimit(newer)], [0, 0])
      assert.deepStrictEqual(yield* older`SELECT count(*) AS rows FROM counter`, [{ rows: 1_000 }])
      assert.deepStrictEqual(yield* newer`PRAGMA integrity_check`, [{ integrity_check: 'ok' }])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('ends with the server, whose last connection then leaves no log behind', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const filename = yield* scratch
      yield* Effect.gen(function* () {
        const sql = yield* open(filename)
        yield* makeCounter(sql)
        yield* until(ownLimit(sql), limit => limit === 0)
        yield* addPage(sql)
      }).pipe(Effect.scoped)
      assert.isFalse(yield* fs.exists(`${filename}-wal`))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('is left alone by a command while a server runs, and copied by it when none does', () =>
    Effect.gen(function* () {
      const serverRuns = yield* Ref.make(true)
      const asked = yield* Ref.make(0)
      const sql = yield* open(yield* scratch, {
        besideServer: Effect.andThen(
          Ref.update(asked, times => times + 1),
          Ref.get(serverRuns),
        ),
      })
      yield* StatementCounts.start(sql)
      yield* makeCounter(sql)
      assert.strictEqual(yield* ownLimit(sql), 0)
      // Once at the open, then before each turn it may copy in.
      yield* until(Ref.get(asked), times => times > 4)
      assert.strictEqual(ownCopies(sql), 0)
      yield* Ref.set(serverRuns, false)
      yield* until(log(sql), copied)
      assert.isAbove(ownCopies(sql), 0)
      assert.strictEqual(yield* ownLimit(sql), 8_000)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
