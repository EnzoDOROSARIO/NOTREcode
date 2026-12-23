import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { openStorage, type StorageDriver, StorageDriverAmbiguous, StorageDriverUnknown } from '@notrecode/storage'
import { sqliteDriver } from '@notrecode/storage/platform-sqlite'
import { Context, Effect, FileSystem, Layer, Path } from 'effect'
import { SqlClient } from 'effect/sql'

/**
 * The inputs a profile passes to selection: the drivers it loaded, the id `storage.driver` names and the file to open.
 * Each test varies only the drivers, so it names one id and opens one fresh database.
 */
interface SelectionInputs {
  readonly drivers: ReadonlyArray<StorageDriver>
  readonly driver: string
  readonly filename: string
}

type SelectionError = Effect.Error<ReturnType<typeof openStorage>>

/** What a selection decided: the layer to provide, or the typed refusal, so a test asserts on the refusal as data. */
type Selection =
  | { readonly refused: false; readonly layer: Layer.Layer<SqlClient.SqlClient, unknown> }
  | { readonly refused: true; readonly error: SelectionError }

const select = (inputs: SelectionInputs): Effect.Effect<Selection> =>
  openStorage({
    drivers: inputs.drivers,
    settings: { driver: inputs.driver },
    filename: inputs.filename,
  }).pipe(
    Effect.match({
      onFailure: error => ({ refused: true, error }) as const,
      onSuccess: layer => ({ refused: false, layer }) as const,
    }),
  )

/**
 * A real driver that also counts its openings, so a refusal can be told apart from a selection that opened a database:
 * the fixture is the SQLite driver, and only the counting is added around it.
 */
const counted = (driver: StorageDriver, opened: { count: number }): StorageDriver => ({
  id: driver.id,
  open: options => {
    opened.count += 1
    return driver.open(options)
  },
})

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'selection.db')
})

/** Runs one statement on the layer a selection returned, closing the connection the test opened. */
const query = (layer: Layer.Layer<SqlClient.SqlClient, unknown>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const sql = yield* Effect.map(Layer.build(layer), context => Context.get(context, SqlClient.SqlClient))
      return yield* sql<{ readonly one: number }>`SELECT 1 AS one`
    }),
  )

describe('two drivers claim the configured id', () => {
  it.effect('neither registration order picks a driver, and neither driver is opened', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const first = { count: 0 }
      const second = { count: 0 }
      const loaded = [counted(sqliteDriver, first), counted(sqliteDriver, second)]
      const forwards = yield* select({ drivers: loaded, driver: 'sqlite', filename })
      // Registration order must not decide which driver opens the home's database.
      assert.isTrue(forwards.refused, 'two drivers advertise sqlite, so selecting sqlite must refuse instead of taking the first one')
      const backwards = yield* select({ drivers: [...loaded].reverse(), driver: 'sqlite', filename })
      assert.isTrue(backwards.refused, 'the reversed registration order must refuse the same way')
      assert.strictEqual(first.count, 0, 'a refused selection opens no driver')
      assert.strictEqual(second.count, 0, 'a refused selection opens no driver')
      if (!forwards.refused || !backwards.refused) return
      assert.instanceOf(forwards.error, StorageDriverAmbiguous)
      assert.strictEqual(forwards.error.driver, 'sqlite')
      assert.strictEqual(forwards.error.registrations, 2)
      assert.include(forwards.error.hint, 'sqlite')
      assert.include(forwards.error.hint, 'storageDrivers')
      // The same id and the same count: which driver registered first changes nothing about the refusal.
      assert.instanceOf(backwards.error, StorageDriverAmbiguous)
      assert.strictEqual(backwards.error.driver, forwards.error.driver)
      assert.strictEqual(backwards.error.registrations, forwards.error.registrations)
      assert.strictEqual(backwards.error.hint, forwards.error.hint)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('one driver claims the configured id', () => {
  it.effect('a uniquely named driver still opens the file and runs SQL', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const opened = { count: 0 }
      const selected = yield* select({ drivers: [counted(sqliteDriver, opened)], driver: 'sqlite', filename })
      assert.isFalse(selected.refused, 'one sqlite driver is not ambiguous')
      if (selected.refused) return
      assert.deepStrictEqual(yield* query(selected.layer), [{ one: 1 }])
      assert.strictEqual(opened.count, 1)
      // The real driver, so the file the profile named exists afterwards.
      const fs = yield* FileSystem.FileSystem
      assert.isTrue(yield* fs.exists(filename))
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('an unknown storage.driver', () => {
  it.effect('still fails with StorageDriverUnknown, naming the ids the profile did load', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const selected = yield* select({ drivers: [sqliteDriver], driver: 'postgres', filename })
      assert.isTrue(selected.refused, 'no driver advertises postgres, so nothing was opened')
      if (!selected.refused) return
      assert.instanceOf(selected.error, StorageDriverUnknown)
      assert.strictEqual(selected.error.driver, 'postgres')
      assert.deepStrictEqual(selected.error.known, ['sqlite'])
      assert.include(selected.error.hint, 'sqlite')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('is not an ambiguity when a driver the selection did not ask for is registered twice', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const selected = yield* select({ drivers: [sqliteDriver, sqliteDriver], driver: 'postgres', filename })
      assert.isTrue(selected.refused, 'no driver advertises postgres, so nothing was opened')
      if (!selected.refused) return
      assert.instanceOf(selected.error, StorageDriverUnknown)
      assert.strictEqual(selected.error.driver, 'postgres')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
