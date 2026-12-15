import { definePlugin, provideSetup } from '@notrecode/kernel/plugin'
import { runtimeHome } from '@notrecode/runtime-contracts/profile'
import { Effect } from 'effect'
import { FetchHttpClient } from 'effect/http'
import type { WatchtowerConfig } from './builtin.ts'
import { watchtowerOperations } from './contracts.ts'
import { watchtowerPlugin, watchtowerWeeklyPlugin } from './index.ts'

/**
 * The `watchtower` entry's plugins. The git cache lives under the installation home unless the config names another
 * one; `docsUrls` are read with the fetch client the entry brings.
 */
export const watchtowerEntryPlugins = (config: WatchtowerConfig) => {
  const { weekly, ...settings } = config
  const watchtower = definePlugin({
    id: 'watchtower',
    version: '0.1.0',
    operations: watchtowerOperations,
    setup: Effect.flatMap(runtimeHome, home => watchtowerPlugin({ home, ...settings }).setup),
  })
  return [provideSetup(watchtower, FetchHttpClient.layer), watchtowerWeeklyPlugin(weekly ?? {})]
}
