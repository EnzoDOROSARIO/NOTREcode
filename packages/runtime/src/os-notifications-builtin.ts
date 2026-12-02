import { definePlugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { RuntimeConfig } from './config.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const OsNotificationsConfig = Schema.Struct({
  /** The notification kinds that pop up. Default: `web.access-request`, a browser waiting for the owner to approve it. */
  kinds: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)).annotate({
    description: 'The notification kinds that pop up. Default: `web.access-request`, a browser waiting for the owner to approve it.',
  }),
  /** The notifier to run instead of the one on PATH: `notifySend` (Linux), `terminalNotifier` or `osascript` (macOS). */
  commands: Schema.optionalKey(
    Schema.Struct({
      notifySend: Schema.optionalKey(Schema.NonEmptyString),
      terminalNotifier: Schema.optionalKey(Schema.NonEmptyString),
      osascript: Schema.optionalKey(Schema.NonEmptyString),
    }),
  ).annotate({ description: 'The notifier to run instead of the one on PATH: `notifySend` (Linux), `terminalNotifier` or `osascript` (macOS).' }),
})

/**
 * OS notifications with one-click Approve / Deny for the person at this machine (the installation's participant). Off
 * by default: a popup interrupts the user and spawns a process. `mao plugins enable notification-os` on the machine
 * that runs `mao serve` inside a desktop session; a server with no session degrades to one warning and the inbox.
 */
export const osNotificationsBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'notification-os',
    description: 'OS notifications with one-click Approve / Deny for sign-in requests, through notify-send (Linux) or terminal-notifier / osascript (macOS).',
    enabledByDefault: false,
    config: OsNotificationsConfig,
    manifest: { name: 'OS notifications', requires: { plugins: ['inbox', 'threads', 'runs'] }, capabilities: { permissions: ['process'] } },
    load: async config => {
      const os = await loadPlugin('@maocode/notification-os')
      return [
        definePlugin({
          id: 'notification-os',
          version: '0.1.0',
          setup: Effect.gen(function* () {
            const runtimeConfig = yield* RuntimeConfig
            return yield* os.osNotificationsPlugin({ recipient: runtimeConfig.participant, kinds: config.kinds, commands: config.commands }).setup
          }),
        }),
      ]
    },
  })
