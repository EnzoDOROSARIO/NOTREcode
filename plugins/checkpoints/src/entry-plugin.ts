import { whenLoaded } from '@notrecode/kernel/when-loaded'
import type { Plugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect } from 'effect'
import type { CheckpointsOptions } from './plugin.ts'
import { entries as catalogRows } from './exposures.ts'
import { checkpointsPlugin } from './index.ts'

/** The harness catalog's checkpoints rows are contributed from the module the entry imports lazily, so the plugin module every unit test loads gains no edge to the exposure contract (G15). */
const withCatalog = <R>(plugin: Plugin<R>): Plugin<R> => ({
  id: plugin.id,
  version: plugin.version,
  operations: plugin.operations ?? [],
  setup: Effect.map(plugin.setup, contributions => [
    ...contributions,
    whenLoaded(exposeTools({ name: 'checkpoints-catalog', defaults: true, entries: catalogRows })),
  ]),
})

/** The checkpoints plugin, carrying the rows its operations are classified by. */
export const entryPlugin = (options?: CheckpointsOptions) => withCatalog(checkpointsPlugin(options))
