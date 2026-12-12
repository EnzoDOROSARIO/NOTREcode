import type { PluginSummary } from '@notrecode/runtime/plugin-switch-contracts'
import { Option } from 'effect'

const matches = (pattern: string, operationId: string) => (pattern.endsWith('.*') ? operationId.startsWith(pattern.slice(0, -1)) : pattern === operationId)

/**
 * The turned-off plugin that serves `operationId`, read from `plugins.list`: the server refuses an operation nobody
 * registers in the same words as one it does not expose, so the page asks which plugin would serve it before it blames
 * `server.expose` (golden rule 1, plans/work/any-plugin-off.md S4).
 */
export const disabledPluginServing = (options: { readonly plugins: ReadonlyArray<PluginSummary>; readonly operationId: string }): Option.Option<string> =>
  Option.fromNullishOr(
    options.plugins.find(plugin => plugin.status === 'disabled' && plugin.exposes.some(pattern => matches(pattern, options.operationId)))?.id,
  )
