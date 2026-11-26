import * as NodeServices from '@effect/platform-node/NodeServices'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Layer, Path, type PlatformError, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'

/** A fresh SQLite file per test; scoped to the test that created it. */
const temporaryDatabaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'prompts.db')
}).pipe(Effect.provide(NodeServices.layer))

export const database = Layer.unwrap(Effect.map(temporaryDatabaseFile, (filename: string) => node({ filename })))

/** A connection to a file the test chose, so a second kernel can reopen the same library. */
export const databaseAt = (filename: string): Layer.Layer<SqlClient.SqlClient, SqlError> => node({ filename })

/** Runs `use` on a fresh database file that stays on disk for the whole effect, including any kernel restarted in it. */
export const withDatabaseFile = <A, E>(use: (filename: string) => Effect.Effect<A, E, Scope.Scope>): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      return yield* use(path.join(yield* fs.makeTempDirectoryScoped(), 'prompts.db'))
    }).pipe(Effect.provide(NodeServices.layer)),
  )
