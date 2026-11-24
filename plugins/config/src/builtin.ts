import { builtin, type BuiltinPlugin } from '@maocode/runtime'
import { Schema } from 'effect'

/** `plugins.builtin.config.config`: read on every export, so a change applies live. */
export const ConfigPluginSettings = Schema.Struct({
  shareMaxBytes: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_048_576 })).annotate({
      description: 'Largest export, in share-string characters, that config.export also returns as a pasteable mao1. string.',
      default: 4096,
    }),
  ),
})

/**
 * The built-in list plus the `config` entry, whose registry covers every entry in it (itself included). The plugin
 * module is imported only when the entry is enabled, so a boot that turns it off never evaluates it.
 */
export const withConfigBuiltin = (
  builtins: ReadonlyArray<BuiltinPlugin>,
  options: { readonly enabledByDefault?: boolean } = {},
): ReadonlyArray<BuiltinPlugin> => {
  const entry: BuiltinPlugin = builtin({
    id: 'config',
    description: 'Settings registry: config.get/set/unset/diff/search/schema, export and import.',
    enabledByDefault: options.enabledByDefault ?? true,
    config: ConfigPluginSettings,
    load: async () => [(await import('./plugin.ts')).configPlugin({ builtins: list })],
  })
  const list = [...builtins, entry]
  return list
}
