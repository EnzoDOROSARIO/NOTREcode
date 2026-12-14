import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { runtimeHome } from '@notrecode/runtime-contracts/profile'
import { Effect } from 'effect'
import type { ProcessesConfig, ProcessesSupervisorConfig } from './builtin.ts'
import { processOperations, supervisorOperations } from './contracts.ts'
import { entries as catalogRows, supervisorEntries } from './exposures.ts'
import { processesPlugin } from './plugin.ts'
import { processesSupervisorPlugin } from './supervisor-plugin.ts'

/**
 * The harness catalog's processes rows ride on this entry's setup, contributed here rather than from `plugin.ts`: that
 * module's setup has two return paths and every processes unit test loads it, so the contribution belongs here (G15).
 */
const withCatalog = <R>(plugin: Plugin<R>, name = 'processes-catalog', entries: typeof catalogRows = catalogRows): Plugin<R> => ({
  id: plugin.id,
  version: plugin.version,
  operations: plugin.operations ?? [],
  setup: Effect.map(plugin.setup, contributions => [...contributions, whenLoaded(exposeTools({ name, defaults: true, entries }))]),
})

/** The `processes` entry's plugin: its supervisor lives under the installation home, not a second reading of the environment. */
export const processesEntryPlugin = (config: ProcessesConfig) =>
  withCatalog(
    definePlugin({
      id: 'processes',
      version: '0.1.0',
      operations: processOperations,
      setup: Effect.flatMap(runtimeHome, home => processesPlugin({ ...config, home }).setup),
    }),
  )

export const supervisorEntryPlugin = (config: ProcessesSupervisorConfig) =>
  withCatalog(
    definePlugin({
      id: 'processes-supervisor',
      version: '0.1.0',
      operations: supervisorOperations,
      setup: Effect.flatMap(runtimeHome, home => processesSupervisorPlugin({ ...config, home }).setup),
    }),
    'processes-supervisor-catalog',
    supervisorEntries,
  )
