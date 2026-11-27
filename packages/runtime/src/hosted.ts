import { layer, type Plugin } from '@maocode/kernel'
import { Layer } from 'effect'
import type { SqlClient } from 'effect/sql'

/** Builds only the supplied built-ins with the host's SQLite layer, without loading the local runtime catalog. */
export const hostedKernel = <E, R>(options: {
  readonly plugins: ReadonlyArray<Plugin<SqlClient.SqlClient>>
  readonly storage: Layer.Layer<SqlClient.SqlClient, E, R>
}) => layer(options.plugins).pipe(Layer.provide(options.storage))
