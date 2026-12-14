import { whenLoaded } from '@notrecode/kernel/when-loaded'
import type { Plugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect } from 'effect'
import type { CodemodeSettings, CodemodeOptions } from './contracts.ts'
import { entries as catalogRows } from './exposures.ts'
import { codemodePlugin } from './plugin.ts'

/**
 * The harness catalog's codemode rows are contributed here, from the module the entry imports lazily, so the plugin
 * module every codemode test loads gains no edge to the exposure contract (G15).
 */
const withCatalog = <R>(plugin: Plugin<R>): Plugin<R> => ({
  id: plugin.id,
  version: plugin.version,
  operations: plugin.operations ?? [],
  setup: Effect.map(plugin.setup, contributions => [
    ...contributions,
    whenLoaded(exposeTools({ name: 'codemode-catalog', defaults: true, entries: catalogRows })),
  ]),
})

/** The codemode plugin, carrying the rows its operations are classified by. */
export const codemodeEntryPlugin = (settings: CodemodeSettings = {}, options: CodemodeOptions = {}) => withCatalog(codemodePlugin(settings, options))
