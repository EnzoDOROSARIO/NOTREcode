import { definePlugin } from '@notrecode/kernel/plugin'
import { runtimeHome } from '@notrecode/runtime-contracts/profile'
import { Effect } from 'effect'
import type { ProcessesConfig, ProcessesSupervisorConfig } from './builtin.ts'
import { processOperations, supervisorOperations } from './contracts.ts'
import { processesPlugin } from './plugin.ts'
import { processesSupervisorPlugin } from './supervisor-plugin.ts'

/** The `processes` entry's plugin: its supervisor lives under the installation home, not a second reading of the environment. */
export const processesEntryPlugin = (config: ProcessesConfig) =>
  definePlugin({
    id: 'processes',
    version: '0.1.0',
    operations: processOperations,
    setup: Effect.flatMap(runtimeHome, home => processesPlugin({ ...config, home }).setup),
  })

export const supervisorEntryPlugin = (config: ProcessesSupervisorConfig) =>
  definePlugin({
    id: 'processes-supervisor',
    version: '0.1.0',
    operations: supervisorOperations,
    setup: Effect.flatMap(runtimeHome, home => processesSupervisorPlugin({ ...config, home }).setup),
  })
