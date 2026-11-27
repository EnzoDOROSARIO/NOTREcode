import type { Plugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import type { BuiltinManifest, BuiltinPlugin, RuntimeServices } from './builtins.ts'

type BuiltinOptions<A> = {
  readonly id: string
  readonly description: string
  readonly enabledByDefault: boolean
  readonly enabledWhen?: (config: Schema.Json) => boolean
  readonly config: Schema.Codec<A, unknown>
  readonly manifest?: BuiltinManifest
  readonly threadSettings?: ReadonlyArray<string>
} & (
  | { readonly plugins: (config: A) => ReadonlyArray<Plugin<RuntimeServices>> }
  /** Imported only when the entry is enabled, so a boot that leaves it off never evaluates its module. */
  | { readonly load: (config: A) => Promise<ReadonlyArray<Plugin<RuntimeServices>>> }
)

export const builtin = <A>(options: BuiltinOptions<A>): BuiltinPlugin => ({
  id: options.id,
  description: options.description,
  enabledByDefault: options.enabledByDefault,
  configSchema: options.config,
  ...(options.manifest === undefined ? {} : { manifest: options.manifest }),
  ...(options.enabledWhen === undefined ? {} : { enabledWhen: options.enabledWhen }),
  ...(options.threadSettings === undefined ? {} : { threadSettings: options.threadSettings }),
  resolve: config =>
    Effect.flatMap(Schema.decodeUnknownEffect(options.config)(config, { onExcessProperty: 'error', errors: 'all' }), decoded =>
      'load' in options ? Effect.promise(() => options.load(decoded)) : Effect.succeed(options.plugins(decoded)),
    ),
})
