import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'

/** Foreign keys are off by default in SQLite; plugins that declare them expect them enforced. */
export const withPragmas = <E, R>(client: Layer.Layer<SqlClient.SqlClient, E, R>) =>
  Layer.provideMerge(Layer.effectDiscard(Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => sql`PRAGMA foreign_keys = ON`)), client)
