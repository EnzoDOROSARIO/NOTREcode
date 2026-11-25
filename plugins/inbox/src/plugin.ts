import { contribute, CurrentInvocation, definePlugin, type Invocation, invoke, type Participant } from '@maocode/kernel'
import { reportHealth } from '@maocode/observability/health'
import { migrate } from '@maocode/storage-sqlite'
import { runsApprove, runsCancel, runsPause, runsRecover, runsReject, runsResume, runsRetry, runsStart, type RunState, type RunSummary } from '@maocode/runs'
import { type Message, messagesList, messagesSend, type ParticipantRef, presenceGet, type Thread, threadsGet } from '@maocode/threads/contracts'
import { type EventBusShape, EventBuses, EventTopic } from '@maocode/events-bus'
import { Clock, Effect, Schema, Semaphore, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { effectiveCategories, routeFor } from './categories.ts'
import {
  type AttentionItem,
  type AttentionKind,
  inboxCounts,
  inboxList,
  inboxMarkAllRead,
  inboxMarkRead,
  InboxEvent,
  inboxWatch,
  InboxStorageFailure,
  needsYou,
  notificationsCategories,
  notificationsDeliver,
  notificationsRoute,
  notificationsSend,
  type NotificationCategory,
  type NotificationRoute,
  type NotificationSource,
  notificationsTerminal,
  operations,
} from './contracts.ts'
import { type MentionCandidate, parseMentions, resolveMentions } from './mentions.ts'
import { type InboxChange, type InboxRemoval, makeStore, migrations } from './store.ts'

export interface InboxOptions {
  /**
   * Participants `@name` mentions can resolve to even before they post in the thread. A thread's own participants
   * (creator, message authors, watchers) are always resolved; this directory adds names and agents outside it.
   */
  readonly directory?: ReadonlyArray<MentionCandidate> | undefined
  /**
   * Record what programs ask for with terminal escapes (OSC 9/99/777, through `notifications.terminal`). Default true:
   * a program only sends one when it wants attention. `false` records nothing; the escapes are still stripped from
   * displayed output.
   */
  readonly terminalNotifications?: boolean | undefined
  /**
   * Notification categories, in match order: which rows go to the desktop, to web push and to the in-app badge, and
   * which OS sound plays (`null` = silent). An entry whose id matches a default replaces it; the remaining defaults
   * follow the configured entries. Absent = the defaults.
   */
  readonly categories?: ReadonlyArray<NotificationCategory> | undefined
}

const Published = Schema.Struct({ participant: Schema.String, cursor: Schema.Number, event: InboxEvent })

/** The change feed on the event bus: every process sharing the bus backend sees it. */
const inboxTopic = EventTopic.make({ name: 'inbox.changes', schema: Published })

/** The bus and the write order for one database, kept across kernel reloads by the shared `SqlClient`. */
interface Live {
  readonly bus: EventBusShape
  readonly writes: Semaphore.Semaphore
}

const lives = new WeakMap<SqlClient.SqlClient, Live>()

const liveFor = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const existing = lives.get(sql)
    if (existing) return existing
    const created: Live = { bus: yield* EventBuses.resolve(sql), writes: yield* Semaphore.make(1) }
    const live = lives.get(sql) ?? created
    lives.set(sql, live)
    return live
  })

const toRef = (participant: Participant): ParticipantRef => ({
  id: participant.id,
  kind: participant.kind,
  installation: participant.installation ?? null,
})

/** The human a participant acts for: a human itself, or the human an agent/service runs on behalf of. */
const humanBehind = (participant: Participant): ParticipantRef | undefined => {
  if (participant.kind === 'human') return toRef(participant)
  if (participant.onBehalfOf?.kind === 'human') return toRef(participant.onBehalfOf)
  return undefined
}

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

const attentionKindFor = (state: RunState): AttentionKind | undefined => {
  if (state === 'waitingApproval') return 'needsApproval'
  if (state === 'failed') return 'failed'
  if (state === 'completed') return 'finished'
  return undefined
}

/** What one recipient should see for a run, and whether external channels may deliver it. */
interface RunRecipient {
  readonly participant: ParticipantRef
  readonly kind: AttentionKind
  readonly title: string
  readonly body: string
  readonly notify: boolean
}

const runTitle = (kind: AttentionKind, run: RunSummary): string =>
  kind === 'needsApproval' ? `Approval needed: ${run.kind}` : kind === 'failed' ? `Run failed: ${run.kind}` : `Run finished: ${run.kind}`

const runBody = (kind: AttentionKind, run: RunSummary, thread: Thread | undefined): string => {
  if (kind === 'needsApproval') return run.pendingApproval?.reason ?? `Run ${run.runId} is waiting for an approval.`
  if (kind === 'failed') return run.reason ?? `Run ${run.runId} (${run.kind}) failed; retry it with runs.retry.`
  return thread === undefined ? `Run ${run.runId} completed.` : `Completed in “${thread.title}”.`
}

/**
 * The inbox: per-participant attention rows derived from run and message events through `observe` contributions (no
 * polling), plus generic notifications and a delivery contribution point. Setup needs the `SqlClient` the entry point
 * provides and applies this plugin's migrations.
 */
export const makeInboxPlugin = (options: InboxOptions = {}) =>
  definePlugin({
    id: 'inbox',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'inbox', migrations })
      const store = makeStore({ sql })
      const live = yield* liveFor(sql)
      const directory = options.directory ?? []
      const categories = effectiveCategories(options.categories)
      const withWrites = <A, E, R>(effect: Effect.Effect<A, E, R>) => Semaphore.withPermit(live.writes)(effect)

      const logFailure = (what: string) =>
        Effect.catchCause(cause =>
          Effect.andThen(
            Effect.logWarning(`inbox: ${what}; the operation it observed is unaffected`, { cause: String(cause) }),
            reportHealth({
              source: 'inbox.observer',
              problem: `inbox: ${what}`,
              hint: 'The item is missing from the inbox; check that the SQLite database under MAOCODE_HOME is writable. The run or message itself is unaffected (runs.list, messages.list).',
              cause,
            }),
          ),
        )

      const publish = (change: InboxChange) =>
        live.bus.publish(inboxTopic, {
          participant: change.item.participant.id,
          cursor: change.cursor,
          event: { _tag: 'Upserted', item: change.item, cursor: change.cursor },
        })

      const publishRemoval = (removal: { readonly id: string; readonly cursor: number; readonly participant: string }) =>
        live.bus.publish(inboxTopic, {
          participant: removal.participant,
          cursor: removal.cursor,
          event: { _tag: 'Removed', id: removal.id, cursor: removal.cursor },
        })

      /**
       * Best effort by design: delivery plugins observe `notifications.deliver`, and their failures must never fail the
       * call that recorded the item. `notify: false` keeps external channels quiet while the row still lands in the inbox.
       */
      const deliver = (item: AttentionItem, notify: boolean, route: NotificationRoute) =>
        invoke(notificationsDeliver, { item, notify, route }).pipe(
          Effect.asVoid,
          Effect.catchCause(cause =>
            Effect.andThen(
              Effect.logWarning('inbox: delivering an item failed; it is recorded and can be read with inbox.list', { cause: String(cause) }),
              reportHealth({
                source: 'inbox.delivery',
                problem: 'a delivery plugin failed to send an inbox item',
                hint: 'The item is still in the inbox (inbox.list); check the delivery plugin settings (plugins.builtin.inbox.config.desktopNotifications).',
                cause,
              }),
            ),
          ),
        )

      const record = (input: {
        readonly participant: ParticipantRef
        readonly thread: string | null
        readonly runId: string | null
        readonly kind: AttentionKind
        readonly title: string
        readonly body: string
        readonly url: string | null
        readonly source?: NotificationSource | null
        readonly dedupeKey: string
        readonly notify: boolean
      }) =>
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis
          const route = routeFor({ categories, kind: input.kind, source: input.source ?? null })
          const item: AttentionItem = {
            id: crypto.randomUUID(),
            participant: input.participant,
            thread: input.thread,
            runId: input.runId,
            kind: input.kind,
            needsYou: needsYou(input.kind),
            title: clip(input.title, 200),
            body: clip(input.body, 2_000),
            url: input.url,
            source: input.source ?? null,
            status: route.channels.includes('inApp') ? 'unread' : 'read',
            createdAt: at,
            updatedAt: at,
          }
          const change = yield* store.insert({ item, dedupeKey: input.dedupeKey })
          yield* publish(change)
          yield* deliver(change.item, input.notify, route)
          return change.item
        })

      const threadOf = (thread: string | null) =>
        thread === null
          ? Effect.succeed(undefined)
          : invoke(threadsGet, { thread }).pipe(
              Effect.catch(error => Effect.map(Effect.logDebug('inbox: thread unreadable', { error: String(error) }), () => undefined)),
            )

      /** Presence is a per-process query; a failure means "nobody is watching", never a broken inbox. */
      const watcherIds = (thread: string) =>
        invoke(presenceGet, { thread }).pipe(
          Effect.map(presence => presence.watchers.map(watcher => watcher.id)),
          Effect.catch(error => Effect.map(Effect.logDebug('inbox: presence unreadable', { error: String(error) }), (): ReadonlyArray<string> => [])),
        )

      const recipientsFor = (run: RunSummary, kind: AttentionKind, invocation: Invocation) =>
        Effect.gen(function* () {
          const thread = yield* threadOf(run.threadId)
          const title = runTitle(kind, run)
          const body = runBody(kind, run, thread)
          if (kind === 'finished') {
            if (thread === undefined || thread.createdBy.kind !== 'human') return [] satisfies ReadonlyArray<RunRecipient>
            const creator = thread.createdBy
            const watching = new Set(yield* watcherIds(thread.id))
            return [{ participant: creator, kind, title, body, notify: !watching.has(creator.id) }] satisfies ReadonlyArray<RunRecipient>
          }
          const recipients = new Map<string, RunRecipient>()
          const actor = humanBehind(invocation.participant)
          if (actor !== undefined) recipients.set(actor.id, { participant: actor, kind, title, body, notify: true })
          if (thread !== undefined && thread.createdBy.kind === 'human' && !recipients.has(thread.createdBy.id))
            recipients.set(thread.createdBy.id, { participant: thread.createdBy, kind, title, body, notify: true })
          return [...recipients.values()] satisfies ReadonlyArray<RunRecipient>
        })

      /**
       * One run, one row per recipient: the row follows the run's state (`needsApproval` → `failed` → `finished`), and
       * leaving those states removes it. Re-observing the same state keeps a read row read instead of resurrecting it.
       */
      const syncRun = (run: RunSummary) =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const kind = attentionKindFor(run.state)
          const existing = yield* store.itemsForRun(run.runId)
          const wanted: ReadonlyArray<RunRecipient> = kind === undefined ? [] : yield* recipientsFor(run, kind, invocation)
          const keep = new Map(wanted.map(recipient => [recipient.participant.id, recipient]))
          const at = yield* Clock.currentTimeMillis
          const stale = existing.filter(item => !keep.has(item.participant.id))
          const removals = yield* Effect.forEach(stale, item =>
            Effect.map(store.remove(item.id), (removal): (InboxRemoval & { readonly participant: string }) | undefined =>
              removal === undefined ? undefined : { ...removal, participant: item.participant.id },
            ),
          )
          yield* Effect.forEach(removals, removal => (removal === undefined ? Effect.void : publishRemoval(removal)), { discard: true })
          yield* Effect.forEach(wanted, recipient => {
            const prior = existing.find(item => item.participant.id === recipient.participant.id)
            // Same ask, observed again (a redelivered approval, a repeated start): keep the row, and keep it read.
            if (prior !== undefined && prior.kind === recipient.kind && prior.title === recipient.title && prior.body === recipient.body) return Effect.void
            const route = routeFor({ categories, kind: recipient.kind, source: null })
            const item: AttentionItem = {
              id: prior?.id ?? crypto.randomUUID(),
              participant: recipient.participant,
              thread: run.threadId,
              runId: run.runId,
              kind: recipient.kind,
              needsYou: needsYou(recipient.kind),
              title: clip(recipient.title, 200),
              body: clip(recipient.body, 2_000),
              url: null,
              source: null,
              status: route.channels.includes('inApp') ? 'unread' : 'read',
              createdAt: prior?.createdAt ?? at,
              updatedAt: at,
            }
            const write: Effect.Effect<InboxChange | undefined, InboxStorageFailure> =
              prior === undefined ? store.insert({ item, dedupeKey: `run:${item.participant.id}:${run.runId}` }) : store.update(item)
            return Effect.flatMap(write, change =>
              change === undefined ? Effect.void : Effect.andThen(publish(change), deliver(change.item, recipient.notify, route)),
            )
          })
        }).pipe(withWrites, logFailure('could not update a run’s attention row'))

      /** Everything `@token` can resolve to in this thread: its creator, people who posted, current watchers, the directory. */
      const mentionCandidates = (message: Message, thread: Thread | undefined) =>
        Effect.gen(function* () {
          const candidates = new Map<string, MentionCandidate>()
          const addRef = (participant: ParticipantRef | null | undefined) => {
            if (participant === null || participant === undefined) return
            if (candidates.has(participant.id)) return
            const candidate: MentionCandidate = { id: participant.id, kind: participant.kind }
            if (participant.installation === null) candidates.set(participant.id, candidate)
            else candidates.set(participant.id, { ...candidate, installation: participant.installation })
          }
          for (const entry of directory) candidates.set(entry.id, entry)
          addRef(message.author)
          addRef(message.onBehalfOf)
          addRef(thread?.createdBy ?? undefined)
          const recent = yield* invoke(messagesList, { thread: message.thread, limit: 100, order: 'desc' }).pipe(
            Effect.catch(error =>
              Effect.map(Effect.logDebug('inbox: thread messages unreadable for mentions', { error: String(error) }), () => ({ messages: [] })),
            ),
          )
          for (const entry of recent.messages) {
            addRef(entry.author)
            addRef(entry.onBehalfOf)
          }
          const watching = yield* invoke(presenceGet, { thread: message.thread }).pipe(
            Effect.map(presence => presence.watchers),
            Effect.catch(error =>
              Effect.map(Effect.logDebug('inbox: presence unreadable for mentions', { error: String(error) }), (): ReadonlyArray<ParticipantRef> => []),
            ),
          )
          for (const watcher of watching) addRef(watcher)
          return [...candidates.values()]
        })

      /** A mention row per mentioned participant, deduplicated by message and recipient, never for the author. */
      const observeMessage = (message: Message) =>
        Effect.gen(function* () {
          const text = message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')
          if (parseMentions(text).length === 0) return
          const thread = yield* threadOf(message.thread)
          const candidates = yield* mentionCandidates(message, thread)
          const mentioned = resolveMentions({ text, candidates }).filter(candidate => candidate.id !== message.author.id)
          if (mentioned.length === 0) return
          const title = thread === undefined ? 'You were mentioned' : `Mentioned in ${thread.title}`
          const body = clip(text, 500)
          yield* withWrites(
            Effect.forEach(
              mentioned,
              candidate =>
                record({
                  participant: { id: candidate.id, kind: candidate.kind, installation: candidate.installation ?? null },
                  thread: message.thread,
                  runId: null,
                  kind: 'mentioned',
                  title,
                  body,
                  url: null,
                  dedupeKey: `mention:${candidate.id}:${message.id}`,
                  notify: true,
                }),
              { concurrency: 1, discard: true },
            ),
          )
        }).pipe(logFailure('could not record a mention'))

      const matches = (input: { readonly status: 'unread' | 'all'; readonly thread?: string | undefined }, event: InboxEvent): InboxEvent => {
        if (event._tag !== 'Upserted') return event
        if (input.thread !== undefined && event.item.thread !== input.thread) return { _tag: 'Removed', id: event.item.id, cursor: event.cursor }
        if (input.status === 'unread' && event.item.status === 'read') return { _tag: 'Removed', id: event.item.id, cursor: event.cursor }
        return event
      }

      return [
        contribute(inboxList).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              const items = yield* store.list({
                participant: invocation.participant.id,
                status: input.status ?? 'unread',
                thread: input.thread,
                limit: input.limit ?? 50,
              })
              return { items }
            }),
        }),
        contribute(inboxWatch).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Stream.unwrap(
              Effect.gen(function* () {
                const invocation = yield* CurrentInvocation
                const participant = invocation.participant.id
                const status = input.status ?? 'unread'
                // Subscribe before the snapshot: a change committed in between is in the snapshot or has a higher cursor.
                const subscription = yield* live.bus.subscribe(inboxTopic)
                const snapshot = yield* store.snapshot({ participant, status, thread: input.thread })
                const seen = Math.max(input.after ?? 0, snapshot.cursor)
                // A lagged watcher missed changes: a fresh snapshot replaces its view, as after a restart.
                const deltas = subscription.pipe(
                  Stream.filter(delivery => delivery._tag === 'Lagged' || (delivery.value.participant === participant && delivery.value.cursor > seen)),
                  Stream.mapEffect((delivery): Effect.Effect<InboxEvent, InboxStorageFailure> => {
                    if (delivery._tag === 'Event') return Effect.succeed(matches({ status, thread: input.thread }, delivery.value.event))
                    return Effect.map(store.snapshot({ participant, status, thread: input.thread }), next => ({
                      _tag: 'Snapshot',
                      items: next.items,
                      cursor: next.cursor,
                    }))
                  }),
                )
                return Stream.concat(Stream.succeed<InboxEvent>({ _tag: 'Snapshot', items: snapshot.items, cursor: snapshot.cursor }), deltas)
              }),
            ),
        }),
        contribute(inboxMarkRead).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            withWrites(
              Effect.gen(function* () {
                const invocation = yield* CurrentInvocation
                const result = yield* store.markRead({ participant: invocation.participant.id, ids: input.ids })
                yield* Effect.forEach(result.changes, publish, { discard: true })
                return { marked: result.marked }
              }),
            ),
        }),
        contribute(inboxMarkAllRead).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            withWrites(
              Effect.gen(function* () {
                const invocation = yield* CurrentInvocation
                const result = yield* store.markAllRead({ participant: invocation.participant.id, thread: input.thread })
                yield* Effect.forEach(result.changes, publish, { discard: true })
                return { marked: result.marked }
              }),
            ),
        }),
        contribute(inboxCounts).impl({
          name: 'sqlite',
          strength: 'default',
          run: () =>
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              return yield* store.counts(invocation.participant.id)
            }),
        }),
        contribute(notificationsSend).impl({
          name: 'inbox',
          strength: 'default',
          run: input =>
            withWrites(
              record({
                participant: input.participant,
                thread: input.thread ?? null,
                runId: null,
                kind: 'notification',
                title: input.title,
                body: input.body,
                url: input.url ?? null,
                source: input.source ?? null,
                dedupeKey: `notification:${crypto.randomUUID()}`,
                notify: true,
              }),
            ),
        }),
        contribute(notificationsTerminal).impl({
          name: 'inbox',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              if (options.terminalNotifications === false) return { items: [] }
              const recipient = input.participant ?? humanBehind((yield* CurrentInvocation).participant)
              if (recipient === undefined) {
                yield* Effect.logDebug('inbox: a terminal notification has no human to notify; pass `participant`', { source: input.source })
                return { items: [] }
              }
              const fallbackTitle = `${input.source.kind} ${input.source.id}`
              const items = yield* withWrites(
                Effect.forEach(
                  input.notifications,
                  notification => {
                    const title = notification.title.trim() === '' ? fallbackTitle : notification.title.trim()
                    const body = notification.body.trim() === '' ? title : notification.body.trim()
                    return record({
                      participant: recipient,
                      thread: input.thread ?? null,
                      runId: null,
                      kind: 'notification',
                      title,
                      body,
                      url: null,
                      source: input.source,
                      dedupeKey: `terminal:${crypto.randomUUID()}`,
                      notify: true,
                    })
                  },
                  { concurrency: 1 },
                ),
              )
              return { items }
            }),
        }),
        contribute(notificationsDeliver).impl({ name: 'inbox', strength: 'default', run: input => Effect.succeed(input.item) }),
        contribute(notificationsCategories).impl({
          name: 'inbox',
          strength: 'default',
          run: () => Effect.succeed({ categories }),
        }),
        contribute(notificationsRoute).impl({
          name: 'inbox',
          strength: 'default',
          run: input => Effect.succeed(routeFor({ categories, kind: input.kind, source: input.source ?? null })),
        }),

        contribute(runsStart).observe({
          name: 'attention',
          tap: event => (event._tag === 'Succeeded' ? syncRun(event.output) : Effect.void),
        }),
        contribute(runsResume).observe({
          name: 'attention',
          tap: event => (event._tag === 'Succeeded' ? syncRun(event.output) : Effect.void),
        }),
        contribute(runsRetry).observe({
          name: 'attention',
          tap: event => (event._tag === 'Succeeded' ? syncRun(event.output) : Effect.void),
        }),
        contribute(runsApprove).observe({
          name: 'attention',
          tap: event => (event._tag === 'Succeeded' ? syncRun(event.output.run) : Effect.void),
        }),
        contribute(runsReject).observe({
          name: 'attention',
          tap: event => (event._tag === 'Succeeded' ? syncRun(event.output.run) : Effect.void),
        }),
        contribute(runsPause).observe({
          name: 'attention',
          tap: event => (event._tag === 'Succeeded' ? syncRun(event.output.run) : Effect.void),
        }),
        contribute(runsCancel).observe({
          name: 'attention',
          tap: event => (event._tag === 'Succeeded' ? syncRun(event.output.run) : Effect.void),
        }),
        contribute(runsRecover).observe({
          name: 'attention',
          tap: event => (event._tag === 'Succeeded' ? Effect.forEach(event.output.resumed, syncRun, { discard: true }) : Effect.void),
        }),
        contribute(messagesSend).observe({
          name: 'mentions',
          tap: event => (event._tag === 'Succeeded' ? observeMessage(event.output) : Effect.void),
        }),
      ]
    }),
  })

/** The inbox with no directory beyond the participants a thread already knows. */
export const inboxPlugin = makeInboxPlugin()
