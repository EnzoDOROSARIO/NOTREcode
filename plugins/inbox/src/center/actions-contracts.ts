import { Schema } from 'effect'

export class ActionNotAllowed extends Schema.TaggedError<ActionNotAllowed>()('ActionNotAllowed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class NotificationClosed extends Schema.TaggedError<NotificationClosed>()('NotificationClosed', {
  resolution: Schema.Literals(['resolved', 'expired', 'changed', 'acted']),
  message: Schema.String,
  hint: Schema.String,
}) {}

export class NotificationActionFailed extends Schema.TaggedError<NotificationActionFailed>()('NotificationActionFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}
