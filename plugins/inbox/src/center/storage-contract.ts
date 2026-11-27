import { NotificationResolution } from '@maocode/runtime-contracts/notifications'
import { Schema } from 'effect'
import { Notice } from './model.ts'

const Millis = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const InboxSnooze = Schema.Union([Schema.TaggedStruct('Until', { at: Millis }), Schema.TaggedStruct('UntilChange', {})])
export type InboxSnooze = typeof InboxSnooze.Type

/** The recipient-owned state and the stored preview available to a separately composed action adapter. */
export const CenterFields = {
  notification: Schema.NullOr(Notice),
  seenAt: Schema.NullOr(Millis),
  archivedAt: Schema.NullOr(Millis),
  snooze: Schema.NullOr(InboxSnooze),
  expiresAt: Schema.NullOr(Millis),
  resolvedAt: Schema.NullOr(Millis),
  resolution: Schema.NullOr(NotificationResolution),
}

export const InboxView = Schema.Literals(['needs-you', 'all', 'unread', 'snoozed', 'archived'])
export type InboxView = typeof InboxView.Type
