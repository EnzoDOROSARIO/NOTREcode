import { Schema } from 'effect'

/** What `plugins.builtin.notification-os.config` holds. */
export const OsNotificationsSettings = Schema.Struct({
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
  /** Send each notification through this command instead of the desktop notifier, as argv with `{title}` and `{message}` replaced. */
  forward: Schema.optionalKey(Schema.NonEmptyArray(Schema.NonEmptyString)).annotate({
    description:
      'Send each notification through this command instead of the desktop notifier, as arguments with {title} and {message} (the match code) replaced and no shell: ["ntfy", "publish", "my-topic", "{title} · {message}"] reaches a phone, ["mail", "-s", "{title} · {message}", "me@example.com"] a mailbox. Keep tokens in the tool’s own config, never here.',
  }),
})
export type OsNotificationsSettings = typeof OsNotificationsSettings.Type
