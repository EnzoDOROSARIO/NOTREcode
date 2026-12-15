import { whenLoaded } from '@notrecode/kernel/when-loaded'
import type { Plugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect } from 'effect'
import type { CodeIntelSettings } from './contracts.ts'
import { entries as catalogRows } from './exposures.ts'
import { codeIntelPlugin } from './index.ts'

/**
 * The harness catalog's code-intel rows ride on the entry's setup, contributed from this lazily imported module rather
 * than from `plugin.ts`: the module every code-intel unit test loads never pulls the exposure contract in (G15).
 */
const withCatalog = <R>(plugin: Plugin<R>): Plugin<R> => ({
  id: plugin.id,
  version: plugin.version,
  operations: plugin.operations ?? [],
  setup: Effect.map(plugin.setup, contributions => [
    ...contributions,
    whenLoaded(exposeTools({ name: 'code-intel-catalog', defaults: true, entries: catalogRows })),
  ]),
})

/** The `code-intel` entry's plugin, with the rows its operations are classified by. */
export const codeIntelEntryPlugin = (config: CodeIntelSettings) => withCatalog(codeIntelPlugin(config))
