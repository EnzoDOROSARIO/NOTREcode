import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'

/**
 * `secrets.list` (`notre secrets`, Settings › Secrets): the aliases the configuration and plugins reference, the variable
 * each reads, whether that variable is set, and where each alias is written. On by default: it costs nothing until
 * called, and its module is imported only when enabled.
 */
export const secretsBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'secrets',
    description: 'List the secret references the configuration and plugins use and whether each is set; values never leave the server.',
    enabledByDefault: true,
    config: Schema.Struct({}),
    manifest: { tags: ['security'], area: 'data', capabilities: { operations: ['secrets.list'], permissions: ['fs'] } },
    load: async () => [(await import('./secrets-catalog.ts')).secretsPlugin],
  })
