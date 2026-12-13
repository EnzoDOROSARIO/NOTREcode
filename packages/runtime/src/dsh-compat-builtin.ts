import { PluginControl } from '@notrecode/runtime-contracts/services'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const DshCompatConfig = Schema.Struct({
  /** Where `@dshfiles/<name>` packages live, for `dsh.profile`. Default `~/dev/dshfiles/plugins/@dshfiles`. */
  pluginsRoot: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description: 'Where `@dshfiles/<name>` packages live, for `dsh.profile`. Default `~/dev/dshfiles/plugins/@dshfiles`.',
  }),
})

/**
 * DSH host compatibility (`dsh.inspect`, `dsh.import`, `dsh.sync`, `dsh.profile`): loads DSH/Cordis plugins unmodified
 * as isolated stdio plugins. Off by default: nothing runs until a call, but its tools are only useful to DSH users.
 */
export const dshCompatBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'dsh-compat',
    description: 'DSH/Cordis plugin compatibility: inspect, import (isolated, tools as operations), sync from upstream, and map DSH profiles.',
    enabledByDefault: false,
    config: DshCompatConfig,
    manifest: {
      tags: ['integrations'],
      area: 'plugins',
      name: 'DSH compatibility',
      capabilities: { operations: ['dsh.*'], permissions: ['fs', 'process', 'operations'], access: { operations: ['plugins.install'] } },
    },
    // Imported lazily: a boot never evaluates the YAML parser or the runner glue unless the entry is enabled.
    load: async config => {
      const { dshCompatPlugin, operations } = await loadPlugin('@notrecode/dsh-compat')
      return [
        definePlugin({
          id: 'dsh-compat',
          version: '0.1.0',
          operations,
          setup: Effect.gen(function* () {
            const control = yield* PluginControl
            const active = yield* control.active
            return yield* dshCompatPlugin({
              home: control.home,
              ...(config.pluginsRoot === undefined ? {} : { pluginsRoot: config.pluginsRoot }),
              // `tools.exposed` belongs to the mcp built-in; marking without it would target an operation this generation lacks.
              expose: active.builtin.includes('mcp'),
            }).setup
          }),
        }),
      ]
    },
  })
