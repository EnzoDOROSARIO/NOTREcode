import type { EventBus } from '@notrecode/events-bus'
import { layer } from '@notrecode/kernel/kernel'
import { type Plugin } from '@notrecode/kernel/plugin'
import { Layer } from 'effect'
import type { SqlClient } from 'effect/sql'

/**
 * Builds only the supplied built-ins with the host's SQLite layer, without loading the local runtime catalog. The host
 * passes the one `EventBus` every plugin of the kernel shares.
 */
export const hostedKernel = <E, R>(options: {
  readonly plugins: ReadonlyArray<Plugin<SqlClient.SqlClient | EventBus>>
  readonly storage: Layer.Layer<SqlClient.SqlClient, E, R>
  readonly bus: Layer.Layer<EventBus>
}) => layer(options.plugins).pipe(Layer.provide(Layer.merge(options.storage, options.bus)))
