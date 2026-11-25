import { defineOperation } from '@maocode/kernel'
import { ParticipantRef } from '@maocode/threads/contracts'
import { Schema } from 'effect'

const Millis = Schema.Int
const Title = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(200))
const Body = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(2_000))

/** What an attention item asks of its recipient. Drives the ordering ("needs you" first) and the icon a UI shows. */
export const attentionKinds = ['needsApproval', 'failed', 'mentioned', 'finished', 'notification'] as const
export const AttentionKind = Schema.Literals(attentionKinds)
export type AttentionKind = typeof AttentionKind.Type

/**
 * A kind needs the recipient: an approval to answer, a failure to inspect or retry, or a mention to reply to. A
 * finished run and a plain notification are informational.
 */
export const needsYouKinds: ReadonlySet<AttentionKind> = new Set(['needsApproval', 'failed', 'mentioned'])
export const needsYou = (kind: AttentionKind): boolean => needsYouKinds.has(kind)

export const itemStatuses = ['unread', 'read'] as const
export const ItemStatus = Schema.Literals(itemStatuses)
export type ItemStatus = typeof ItemStatus.Type

/**
 * What produced a notification, so a UI can badge it: a managed process (`process`, id = its name), a shell command
 * (`shell`), an external agent CLI (`agent`, id = the agent id), or any other producer a plugin names.
 */
export const NotificationSource = Schema.Struct({
  kind: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/)),
  id: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(200)),
})
export type NotificationSource = typeof NotificationSource.Type

/** Where a notification can reach its recipient: the OS, a browser or phone subscription, or the in-app badge. */
export const notificationChannels = ['desktop', 'push', 'inApp'] as const
export const NotificationChannel = Schema.Literals(notificationChannels)
export type NotificationChannel = typeof NotificationChannel.Type

/** An OS sound name (macOS ships Glass, Basso, Ping…) or `default`; a category's `sound: null` means silent. */
export const SoundName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9 _-]{1,40}$/))
export type SoundName = typeof SoundName.Type

/**
 * One notification category: an ordered rule that picks the channels and sound for the rows it matches first. Categories
 * are data, so a user overrides the defaults from config instead of forking a plugin.
 */
export const NotificationCategory = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/)),
  title: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(80)),
  kinds: Schema.NonEmptyArray(AttentionKind),
  /** Matches the item's source kind; absent means any source (and no source at all). */
  sources: Schema.optionalKey(Schema.Array(NotificationSource.fields.kind)),
  channels: Schema.Array(NotificationChannel),
  /** `null` = silent: the desktop tap passes no sound and web push sends `silent: true`. */
  sound: Schema.NullOr(SoundName),
})
export type NotificationCategory = typeof NotificationCategory.Type

/** What one row gets: the category that matched first, and the channels and sound it names. */
export const NotificationRoute = Schema.Struct({
  category: Schema.String,
  channels: Schema.Array(NotificationChannel),
  sound: Schema.NullOr(Schema.String),
})
export type NotificationRoute = typeof NotificationRoute.Type

/**
 * One inbox row for one recipient. The same event can produce one row per participant and thread; a row is deduplicated
 * by recipient + source (`run:<participant>:<runId>`, `mention:<participant>:<messageId>`, `notification:<id>`), so a
 * run that changes state updates its row instead of piling up.
 */
export const AttentionItem = Schema.Struct({
  id: Schema.String,
  /** Whose inbox holds it. Only that participant sees the row through `inbox.list` and `inbox.watch`. */
  participant: ParticipantRef,
  /** The thread the item belongs to; null when it has no thread (a plain notification, a run started without one). */
  thread: Schema.NullOr(Schema.String),
  /** The run that produced it, for `runs.get`/`runs.approve`; null for mentions and notifications. */
  runId: Schema.NullOr(Schema.String),
  kind: AttentionKind,
  /** Precomputed from `kind` so the ordering is one indexed column, not a CASE in every query. */
  needsYou: Schema.Boolean,
  title: Schema.String,
  body: Schema.String,
  /** A deep link a notification or UI can open; null for derived items, which carry `thread`/`runId` instead. */
  url: Schema.NullOr(Schema.String),
  /** What produced a notification (a process, a command, an agent CLI); null for derived rows and plain notifications. */
  source: Schema.NullOr(NotificationSource),
  status: ItemStatus,
  createdAt: Millis,
  updatedAt: Millis,
})
export type AttentionItem = typeof AttentionItem.Type

/** A subscription element. `cursor` is the position in the item-change log, so a resume never repeats a change. */
export const InboxEvent = Schema.Union([
  Schema.TaggedStruct('Snapshot', { items: Schema.Array(AttentionItem), cursor: Millis }),
  Schema.TaggedStruct('Upserted', { item: AttentionItem, cursor: Millis }),
  Schema.TaggedStruct('Removed', { id: Schema.String, cursor: Millis }),
])
export type InboxEvent = typeof InboxEvent.Type

export const InboxCounts = Schema.Struct({
  unread: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  needsYou: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** One entry per kind, in `attentionKinds` order, counting unread rows only. */
  byKind: Schema.Array(Schema.Struct({ kind: AttentionKind, unread: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) })),
})
export type InboxCounts = typeof InboxCounts.Type

export class InboxStorageFailure extends Schema.TaggedError<InboxStorageFailure>()('InboxStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class InboxItemNotFound extends Schema.TaggedError<InboxItemNotFound>()('InboxItemNotFound', {
  ids: Schema.Array(Schema.String),
  hint: Schema.String,
}) {}

const InboxError = Schema.Union([InboxStorageFailure, InboxItemNotFound])

const StatusFilter = Schema.optionalKey(Schema.Literals(['unread', 'all']))
const Limit = Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })))

export const inboxList = defineOperation({
  id: 'inbox.list',
  kind: 'query',
  description:
    'The calling participant’s inbox, "needs you" items first (approvals, failures, mentions) then newest: unread rows by default, or every row with `status: "all"`. Narrow to one thread with `thread`.',
  input: Schema.Struct({ status: StatusFilter, thread: Schema.optionalKey(Schema.String), limit: Limit }),
  output: Schema.Struct({ items: Schema.Array(AttentionItem) }),
  error: InboxStorageFailure,
})

export const inboxWatch = defineOperation({
  id: 'inbox.watch',
  kind: 'subscription',
  description:
    'Live view of the calling participant’s inbox: a snapshot of the current rows, then one event per change. Reconnect with the last `cursor` you saw to resume without gaps or duplicates.',
  input: Schema.Struct({ after: Schema.optionalKey(Millis), status: StatusFilter, thread: Schema.optionalKey(Schema.String) }),
  output: InboxEvent,
  error: InboxStorageFailure,
  // A reload restarts from the last cursor and re-sends the snapshot, so new contributions apply without replaying.
  onGenerationChange: 'restart',
  resume: { cursor: event => String(event.cursor), from: (input, cursor) => ({ ...input, after: Number(cursor) }) },
})

export const inboxMarkRead = defineOperation({
  id: 'inbox.markRead',
  kind: 'mutation',
  description:
    'Mark inbox rows read. Unknown ids, or ids of another participant, fail with `InboxItemNotFound` and nothing changes. Runs only when the user asked.',
  input: Schema.Struct({ ids: Schema.NonEmptyArray(Schema.String) }),
  output: Schema.Struct({ marked: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  error: InboxError,
})

export const inboxMarkAllRead = defineOperation({
  id: 'inbox.markAllRead',
  kind: 'mutation',
  description: 'Mark every unread inbox row read, or only the rows of one `thread`. Runs only when the user asked.',
  input: Schema.Struct({ thread: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({ marked: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  error: InboxStorageFailure,
})

export const inboxCounts = defineOperation({
  id: 'inbox.counts',
  kind: 'query',
  description: 'Badge counts for the calling participant’s inbox: unread rows, how many need the participant, and unread rows per kind.',
  input: Schema.Struct({}),
  output: InboxCounts,
  error: InboxStorageFailure,
})

export const notificationsSend = defineOperation({
  id: 'notifications.send',
  kind: 'mutation',
  description:
    'Record a notification in a participant’s inbox and hand it to the delivery plugins. Delivery is best effort and never fails the call. Runs only when the user asked to notify.',
  input: Schema.Struct({
    participant: ParticipantRef,
    title: Title,
    body: Body,
    url: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
    /** The thread the notification belongs to, so the thread's unread badge counts it. */
    thread: Schema.optionalKey(Schema.String),
    source: Schema.optionalKey(NotificationSource),
  }),
  output: AttentionItem,
  error: InboxStorageFailure,
})

export const TerminalNotificationInput = Schema.Struct({
  title: Schema.String.check(Schema.isMaxLength(2_000)),
  body: Schema.String.check(Schema.isMaxLength(8_192)),
})

export const notificationsTerminal = defineOperation({
  id: 'notifications.terminal',
  kind: 'mutation',
  description:
    'Records the notifications a program asked for with terminal escapes (OSC 9, OSC 99, OSC 777) in the inbox of the human behind the call (or `participant`), with their source. Called by plugins that read program output (processes, shell, external agent CLIs); returns nothing recorded when `terminalNotifications` is off. Runs only when a program the user started asked to notify.',
  input: Schema.Struct({
    source: NotificationSource,
    thread: Schema.optionalKey(Schema.String),
    participant: Schema.optionalKey(ParticipantRef),
    notifications: Schema.NonEmptyArray(TerminalNotificationInput),
  }),
  output: Schema.Struct({ items: Schema.Array(AttentionItem) }),
  error: InboxStorageFailure,
})

/**
 * The delivery contribution point: after an item is recorded, the inbox calls this operation so delivery plugins can
 * send it (desktop, web push, mobile). Contribute an `observe` tap on its `Succeeded` event. `notify: false` means the
 * recipient already watches the thread, so external channels stay quiet while the item is still recorded. Internal:
 * callers use `notifications.send`; no plugin implements it (the inbox default echoes the item).
 */
export const notificationsDeliver = defineOperation({
  id: 'notifications.deliver',
  kind: 'mutation',
  description:
    'Internal to the inbox plugin: delivers one recorded item to the configured channels. Contribute an observe tap; delivery must be best effort and isolated. Runs only when the user asked.',
  input: Schema.Struct({ item: AttentionItem, notify: Schema.Boolean, route: NotificationRoute }),
  output: AttentionItem,
  error: InboxStorageFailure,
})

/** The effective category list: the configured entries first, then every default they do not replace. */
export const notificationsCategories = defineOperation({
  id: 'notifications.categories',
  kind: 'query',
  description:
    'The effective notification categories, in match order: each says which kinds and sources it covers, and which channels and sound a matching row gets. Configure them with `inbox.categories`.',
  input: Schema.Struct({}),
  output: Schema.Struct({ categories: Schema.Array(NotificationCategory) }),
})

/** Which category a kind and source route to: first match wins, `other` when nothing matches. */
export const notificationsRoute = defineOperation({
  id: 'notifications.route',
  kind: 'query',
  description: 'Which channels and sound a notification category uses for one kind and source: the route a recorded row would take. First match wins.',
  input: Schema.Struct({ kind: AttentionKind, source: Schema.optionalKey(NotificationSource) }),
  output: NotificationRoute,
})

export const operations = [
  inboxList,
  inboxWatch,
  inboxMarkRead,
  inboxMarkAllRead,
  inboxCounts,
  notificationsSend,
  notificationsTerminal,
  notificationsDeliver,
  notificationsCategories,
  notificationsRoute,
] as const
