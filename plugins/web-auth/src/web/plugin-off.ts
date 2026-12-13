import { Option, Schema } from 'effect'

/**
 * The fields of a `plugins.list` row this page reads. The page calls it by id: the runtime that owns the contract
 * depends on this plugin, so importing the contract back would close a package cycle.
 */
export const ServingPlugin = Schema.Struct({ id: Schema.String, status: Schema.String, exposes: Schema.Array(Schema.String) })
export type ServingPlugin = typeof ServingPlugin.Type

const matches = (pattern: string, operationId: string) => (pattern.endsWith('.*') ? operationId.startsWith(pattern.slice(0, -1)) : pattern === operationId)

/**
 * The turned-off plugin that serves `operationId`, read from `plugins.list`: the server refuses an operation nobody
 * registers in the same words as one it does not expose, so the page asks which plugin would serve it before it blames
 * `server.expose` (golden rule 1, plans/work/any-plugin-off.md S4).
 */
export const disabledPluginServing = (options: { readonly plugins: ReadonlyArray<ServingPlugin>; readonly operationId: string }): Option.Option<string> =>
  Option.fromNullishOr(
    options.plugins.find(plugin => plugin.status === 'disabled' && plugin.exposes.some(pattern => matches(pattern, options.operationId)))?.id,
  )
