import { participantKinds } from '@notrecode/kernel/vocabulary'
import { SecretReference } from '@notrecode/runtime-contracts/secret-reference'
import { Schema } from 'effect'
import { NotificationCategory } from './contracts.ts'

/** `plugins.builtin.inbox.config.webPush`: present, the `web-push` plugin loads beside the inbox. */
const WebPushConfig = Schema.Struct({
  vapidKey: SecretReference.annotate({ description: "`secret:ALIAS` holding the private VAPID JWK JSON `{ kty: 'EC', crv: 'P-256', d, x, y }`." }),
  subject: Schema.String.check(Schema.isPattern(/^(mailto:|https:\/\/)/)).annotate({
    description: '`mailto:` or `https:` URL the push service can contact about this sender (VAPID requires one).',
  }),
  allowedEndpoints: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: 'Origins allowed on top of the browser push services: a local test server or a self-hosted push service.',
  }),
  ttlSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 }))).annotate({
    description: 'How long a push service keeps an undelivered message, in seconds. Default 86400 (one day).',
  }),
})

/** `plugins.builtin.inbox.config`. */
export const InboxConfig = Schema.Struct({
  directory: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.NonEmptyString, kind: Schema.Literals(participantKinds), name: Schema.optionalKey(Schema.String) })),
  ).annotate({ description: 'Participants `@name` mentions resolve to before they post in a thread.' }),
  terminalNotifications: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Record the notifications programs send with terminal escapes (OSC 9/99/777). On by default; the escapes are stripped from output either way.',
    default: true,
  }),
  categories: Schema.optionalKey(Schema.Array(NotificationCategory)).annotate({
    description:
      'Notification categories, in match order: which rows reach the desktop, web push and the in-app badge, and which OS sound plays (`null` = silent). A configured entry with a default id replaces that default; the remaining defaults follow. Absent = the six defaults (see `notifications.categories`).',
  }),
  webPush: Schema.optionalKey(WebPushConfig).annotate({
    description:
      "Web Push (VISION §6.5): browser and installed-PWA subscriptions for a participant's inbox. Off by default, because it needs a key pair and nothing can be sent until `vapidKey` resolves. `push.publicKey`, `push.subscribe`, `push.list`, `push.unsubscribe` and `push.test` exist only while it is configured.",
  }),
})
export type InboxConfig = typeof InboxConfig.Type
