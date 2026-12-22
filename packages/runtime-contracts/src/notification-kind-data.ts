import { Schema } from 'effect'
import type { NotificationSeverity } from './notifications.ts'

/** The severities of `notifications.ts`, whose module is not loaded here: a plugin manifest is read by far more code than notifies. */
const severities = ['blocking', 'failed', 'ready', 'info'] as const satisfies ReadonlyArray<NotificationSeverity>

/**
 * A kind written as data (M69): what a plugin whose code does not run in the server's process (an isolated install, a
 * plugin written in another language) declares in its manifest's `notifications`. It names no producer and no owner, since
 * those are the plugin's own (`service:<plugin>`), and no payload schema, since a manifest holds no code: its payload is any
 * JSON object. The id still starts with `<plugin>.` and the runtime refuses one that does not.
 */
export const NotificationKindData = Schema.Struct({
  id: Schema.String.check(
    Schema.isMaxLength(200),
    Schema.isPattern(/^[a-z0-9][a-z0-9._-]*\.[a-zA-Z0-9][a-zA-Z0-9._-]*$/u, { message: 'a kind id is "<plugin>.<name>": letters, digits, ".", "_" or "-"' }),
  ),
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  severity: Schema.Literals(severities),
  /** Bumped when what its notices mean changes; 1 when absent. */
  version: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
})
export type NotificationKindData = typeof NotificationKindData.Type
