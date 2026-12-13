import { PluginControl } from '@notrecode/runtime-contracts/services'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/mcp/contracts'
import { Effect, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/** The operations watched by default, as the settings description names them. */
const defaultWatched = ['runs.drive', 'fleet.run', 'fleet.exec', 'tests.run'] as const

const KeepAwakeConfig = Schema.Struct({
  /** `auto` (default): hold only while a run, a fleet command or a test run is in flight; `on`: the whole process; `off`: never. */
  mode: Schema.optionalKey(Schema.Literals(['auto', 'on', 'off'])).annotate({
    description:
      '`auto` (default) holds only while a run, a fleet command or a test run is in flight here, so a one-shot query holds nothing; `on` keeps the machine awake for the whole process; `off` never holds.',
  }),
  /** Also keep the display awake. Default false. */
  keepDisplayAwake: Schema.optionalKey(Schema.Boolean).annotate({ description: 'Also keep the display awake. Default false: only idle sleep is prevented.' }),
  /** macOS: also prevent system sleep, which `caffeinate -s` applies on AC power. Default false. */
  systemSleepOnAc: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'macOS only: also prevent system sleep, which `caffeinate -s` applies on AC power. Default false.',
  }),
  /** The operations whose call means this machine is doing work: their ids, with the words the status shows. Default: runs.drive, fleet.run, fleet.exec, tests.run. */
  watched: Schema.optionalKey(Schema.Array(Schema.Struct({ operation: Schema.NonEmptyString, label: Schema.NonEmptyString }))).annotate({
    description: `The operations whose call means this machine is doing work, by id, with the words keepAwake.status shows. Default: ${defaultWatched.join(', ')}.`,
  }),
  /** The programs to run instead of the ones on PATH, by platform: `caffeinate` (macOS), `systemdInhibit` (Linux), `powershell` (Windows). */
  commands: Schema.optionalKey(
    Schema.Struct({
      caffeinate: Schema.optionalKey(Schema.NonEmptyString),
      systemdInhibit: Schema.optionalKey(Schema.NonEmptyString),
      powershell: Schema.optionalKey(Schema.NonEmptyString),
    }),
  ).annotate({
    description: 'The programs to run instead of the ones on PATH, by platform: `caffeinate` (macOS), `systemdInhibit` (Linux), `powershell` (Windows).',
  }),
})

/**
 * Keeps a machine awake while notrecode works there: one OS assertion (caffeinate, systemd-inhibit, PowerShell), held
 * while a run, a fleet command or a test run is in flight and released with the last one. On by default: setup does no
 * I/O and starts no child until work begins, and a platform without the tool holds nothing and lets the work carry on,
 * reporting the failure in `keepAwake.status` and `notre doctor` rather than on a one-shot command's stderr.
 */
export const keepAwakeBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'keep-awake',
    description:
      'Keep this machine from sleeping while notrecode works on it: one OS sleep inhibitor held while a run, a fleet command or a test run is in flight, released when the last one ends, on process exit or when the plugin unloads. keepAwake.status says who holds it and why.',
    enabledByDefault: true,
    config: KeepAwakeConfig,
    manifest: { tags: ['integrations'], area: 'general', capabilities: { operations: ['keepAwake.status'], permissions: ['process'] } },
    load: async config => {
      const [keepAwake, exposures] = await Promise.all([loadPlugin('@notrecode/keep-awake'), import('@notrecode/keep-awake/exposures')])
      const plugin = keepAwake.systemKeepAwakePlugin(
        {
          mode: config.mode ?? 'auto',
          keepDisplayAwake: config.keepDisplayAwake ?? false,
          systemSleepOnAc: config.systemSleepOnAc ?? false,
          watched: config.watched,
        },
        config.commands,
      )
      return [
        definePlugin({
          id: 'keep-awake',
          version: plugin.version,
          operations: plugin.operations,
          setup: Effect.gen(function* () {
            const active = yield* (yield* PluginControl).active

            return [
              ...(yield* plugin.setup),
              ...(active.builtin.includes('mcp') ? [exposeTools({ name: 'keep-awake', entries: exposures.keepAwakeExposureEntries })] : []),
            ]
          }),
        }),
      ]
    },
  })
