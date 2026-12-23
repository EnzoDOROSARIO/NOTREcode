import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { Cause, Context, Effect, Exit, FileSystem, Layer, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { migrate, openStorage, type StorageDriver, StorageDriverUnknown } from '@notrecode/storage'
import type { StorageSettings } from '@notrecode/storage/settings'
import { type StorageCase, sqlStorageCases } from '@notrecode/storage/testing'
import { sqliteDriver } from '../src/platform-sqlite.ts'

/**
 * A tiny driver written against `@notrecode/storage`'s port alone, for a test that must not touch the disk: it opens an
 * in-memory database and ignores the profile's filename and its read-only flag.
 */
const memoryDriver: StorageDriver = { id: 'memory', open: () => SqliteClient.layer({ filename: ':memory:' }) }

class NotesFailure extends Schema.TaggedError<NotesFailure>()('NotesFailure', { message: Schema.String, hint: Schema.String }) {}

const notesAdd = defineOperation({
  id: 'notes.add',
  kind: 'mutation',
  input: Schema.Struct({ body: Schema.String }),
  output: Schema.Struct({ inserted: Schema.Int }),
  error: NotesFailure,
})

const notesList = defineOperation({
  id: 'notes.list',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Struct({ id: Schema.Int, body: Schema.String })),
  error: NotesFailure,
})

type Note = { readonly id: number; readonly body: string }

const failed = (error: { readonly message: string }) =>
  new NotesFailure({ message: error.message, hint: 'The database the profile opened could not run the statement.' })

/** A plugin that only knows the contract: it migrates in setup, then writes and reads the client setup acquired. */
const notesPlugin = definePlugin({
  id: 'notes',
  version: '1',
  operations: [notesAdd, notesList],
  setup: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* migrate({
      plugin: 'notes',
      migrations: [
        {
          id: '001-notes',
          run: Effect.asVoid(sql`CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)`),
        },
      ],
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catchTag('SqlError', error => Effect.fail(failed(error))),
    )

    return [
      contribute(notesAdd).impl({
        name: 'add',
        run: input =>
          sql`INSERT INTO notes (body) VALUES (${input.body})`.pipe(
            Effect.map(rows => ({ inserted: rows.length })),
            Effect.catchTag('SqlError', error => Effect.fail(failed(error))),
          ),
      }),
      contribute(notesList).impl({
        name: 'list',
        run: () =>
          sql<Note>`SELECT id, body FROM notes ORDER BY id`.pipe(
            Effect.map(rows => rows.map(row => ({ id: row.id, body: row.body }))),
            Effect.catchTag('SqlError', error => Effect.fail(failed(error))),
          ),
      }),
    ]
  }),
})

/** The same plugin, booted on whichever driver `storage.driver` names. */
const bootOn = (options: { readonly drivers: ReadonlyArray<StorageDriver>; readonly settings: StorageSettings; readonly filename: string }) =>
  Effect.gen(function* () {
    const storage = yield* openStorage(options)
    const sql = yield* Effect.map(Layer.build(storage), context => Context.get(context, SqlClient.SqlClient))
    return yield* makeKernel([notesPlugin]).pipe(Effect.provideService(SqlClient.SqlClient, sql))
  })

/** The read/write paths every caller needs: two writes, then the read that sees both. */
const exercise = (kernel: KernelShape) =>
  Effect.gen(function* () {
    yield* kernel.invoke(notesAdd, { body: 'first' })
    yield* kernel.invoke(notesAdd, { body: 'second' })
    return yield* kernel.invoke(notesList, {})
  })

/** One case on one driver, on a database the case opens and closes: the cases assume a fresh instance. */
const runCase = (options: {
  readonly driver: StorageDriver
  readonly settings: StorageSettings
  readonly filename: string
  readonly storageCase: StorageCase
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const layer: Layer.Layer<SqlClient.SqlClient, unknown> = yield* openStorage({
        drivers: [options.driver],
        settings: options.settings,
        filename: options.filename,
      })
      const sql = yield* Effect.map(Layer.build(layer), context => Context.get(context, SqlClient.SqlClient))
      return yield* Effect.exit(options.storageCase.run(sql))
    }),
  )

/** What a failed case said, so the report names the driver error rather than only the driver. */
const said = (exit: Exit.Exit<unknown, unknown>) => (Exit.isSuccess(exit) ? 'ok' : String(Cause.squash(exit.cause)))

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'notes.db')
})

describe('two storage drivers, selected by config', () => {
  it.effect('the kernel runs the same read/write paths on the SQLite driver and on an in-memory driver', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const fakeFile = `${filename}.never-written`
      const real = yield* bootOn({ drivers: [sqliteDriver], settings: { driver: 'sqlite' }, filename })
      const fake = yield* bootOn({ drivers: [memoryDriver], settings: { driver: 'memory' }, filename: fakeFile })
      const written = yield* exercise(real)
      const observed = yield* exercise(fake)
      assert.deepStrictEqual(written, [
        { id: 1, body: 'first' },
        { id: 2, body: 'second' },
      ])
      assert.deepStrictEqual(observed, written)
      // The in-memory driver never opened the file the profile named: the plugin code is shared, the engine is not.
      const fs = yield* FileSystem.FileSystem
      assert.isTrue(yield* fs.exists(filename))
      assert.isFalse(yield* fs.exists(fakeFile))
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('the driver suite observes the same thing on both, so a third party can run it on their own', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const subjects = [
        { name: 'sqlite', driver: sqliteDriver, settings: { driver: 'sqlite' } },
        { name: 'memory', driver: memoryDriver, settings: { driver: 'memory' } },
      ]
      for (const [index, storageCase] of sqlStorageCases.entries()) {
        const outcomes = yield* Effect.forEach(subjects, subject =>
          Effect.map(runCase({ ...subject, filename: `${filename}.${index}`, storageCase }), exit => ({ driver: subject.name, exit })),
        )
        const [first, ...rest] = outcomes
        assert.isDefined(first)
        assert.isTrue(Exit.isSuccess(first.exit), `${first.driver} failed ${storageCase.name}: ${said(first.exit)}`)
        for (const outcome of rest) {
          assert.isTrue(Exit.isSuccess(outcome.exit), `${outcome.driver} failed ${storageCase.name}: ${said(outcome.exit)}`)
          assert.deepStrictEqual(
            Exit.isSuccess(outcome.exit) ? outcome.exit.value : null,
            Exit.isSuccess(first.exit) ? first.exit.value : null,
            `${storageCase.name}: ${outcome.driver} observed something else`,
          )
        }
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('an unknown storage.driver stops the boot, naming the drivers that were loaded', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(openStorage({ drivers: [sqliteDriver, memoryDriver], settings: { driver: 'postgres' }, filename: ':memory:' }))
      assert.instanceOf(error, StorageDriverUnknown)
      assert.strictEqual(error.driver, 'postgres')
      assert.deepStrictEqual(error.known, ['sqlite', 'memory'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
