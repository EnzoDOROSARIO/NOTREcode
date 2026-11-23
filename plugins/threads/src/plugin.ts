import { contribute, CurrentInvocation, definePlugin, type Participant } from '@maocode/kernel'
import { migrate } from '@maocode/storage-sqlite'
import { Clock, Effect, PubSub, Semaphore, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  type Message,
  type MessagesEvent,
  messagesList,
  messagesSend,
  messagesWatch,
  operations,
  type ParticipantRef,
  presenceGet,
  type Thread,
  threadsArchive,
  threadsCreate,
  type ThreadsEvent,
  threadsGet,
  threadsList,
  threadsRename,
  threadsUnarchive,
  threadsWatch,
  type ThreadsStorageFailure,
} from './contracts.ts'
import { makePresence } from './presence.ts'
import { makeStore, migrations } from './store.ts'

const defaultPageSize = 50

const toRef = (participant: Participant): ParticipantRef => ({
  id: participant.id,
  kind: participant.kind,
  installation: participant.installation ?? null,
})

/** Live state of one database in this process: change feeds, the write order and presence. */
interface Live {
  readonly threads: PubSub.PubSub<Thread>
  readonly messages: PubSub.PubSub<Message>
  /** Insert and publish happen under one permit, so the feed carries each thread's messages in seq order. */
  readonly writes: Semaphore.Semaphore
  readonly presence: ReturnType<typeof makePresence>
}

/**
 * Keyed by the `SqlClient` the entry point provides once for every generation, so a reload of any plugin keeps the
 * feeds: subscriptions opened before it still receive what mutations publish after it.
 */
const lives = new WeakMap<SqlClient.SqlClient, Live>()

const liveFor = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const existing = lives.get(sql)
    if (existing) return existing
    const created: Live = {
      threads: yield* PubSub.unbounded<Thread>(),
      messages: yield* PubSub.unbounded<Message>(),
      writes: yield* Semaphore.make(1),
      presence: makePresence(),
    }
    const live = lives.get(sql) ?? created
    lives.set(sql, live)
    return live
  })

/**
 * Threads, messages and presence over SQLite. Setup needs the `SqlClient` the entry point provides and applies this
 * plugin's migrations. Live updates fan out in process only; another process sees them through the transport or
 * federation layer, not through this plugin.
 */
export const threadsPlugin = definePlugin({
  id: 'threads',
  version: '0.1.0',
  operations,
  setup: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* migrate({ plugin: 'threads', migrations })
    const store = makeStore(sql)
    const live = yield* liveFor(sql)
    const publishThread = (thread: Thread) => Effect.as(PubSub.publish(live.threads, thread), thread)
    const changeThread = <E>(change: (at: number) => Effect.Effect<Thread, E>) =>
      Clock.currentTimeMillis.pipe(Effect.flatMap(change), Effect.flatMap(publishThread), Semaphore.withPermit(live.writes))

    return [
      contribute(threadsCreate).impl({
        name: 'sqlite',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            return yield* changeThread(at =>
              store.createThread({
                id: crypto.randomUUID(),
                title: input.title,
                project: input.project ?? null,
                archivedAt: null,
                createdBy: toRef(invocation.participant),
                createdAt: at,
                updatedAt: at,
              }),
            )
          }),
      }),
      contribute(threadsGet).impl({ name: 'sqlite', strength: 'default', run: input => store.getThread(input.thread) }),
      contribute(threadsList).impl({ name: 'sqlite', strength: 'default', run: input => store.listThreads(input) }),
      contribute(threadsRename).impl({
        name: 'sqlite',
        strength: 'default',
        run: input => changeThread(at => store.renameThread({ thread: input.thread, title: input.title, at })),
      }),
      contribute(threadsArchive).impl({
        name: 'sqlite',
        strength: 'default',
        run: input => changeThread(at => store.setArchived({ thread: input.thread, archivedAt: at, at })),
      }),
      contribute(threadsUnarchive).impl({
        name: 'sqlite',
        strength: 'default',
        run: input => changeThread(at => store.setArchived({ thread: input.thread, archivedAt: null, at })),
      }),
      contribute(threadsWatch).impl({
        name: 'sqlite',
        strength: 'default',
        run: input =>
          Stream.unwrap(
            Effect.gen(function* () {
              // Subscribe before reading the snapshot so no change falls between the two; upserts are idempotent.
              const changes = yield* PubSub.subscribe(live.threads)
              const snapshot = yield* store.listThreads(input)
              const deltas = Stream.fromSubscription(changes).pipe(
                Stream.filter(thread => input.project === undefined || thread.project === input.project),
                Stream.map((thread): ThreadsEvent =>
                  thread.archivedAt !== null && input.includeArchived !== true ? { _tag: 'Removed', thread: thread.id } : { _tag: 'Upserted', thread },
                ),
              )
              return Stream.concat(Stream.succeed<ThreadsEvent>({ _tag: 'Snapshot', threads: snapshot }), deltas)
            }),
          ),
      }),

      contribute(messagesSend).impl({
        name: 'sqlite',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            // Provenance comes from the authenticated invocation; the input has no field for it.
            const invocation = yield* CurrentInvocation
            const onBehalfOf = invocation.participant.onBehalfOf
            const appended = yield* store.appendMessage({
              id: crypto.randomUUID(),
              thread: input.thread,
              parts: input.parts,
              author: toRef(invocation.participant),
              onBehalfOf: onBehalfOf === undefined ? null : toRef(onBehalfOf),
              correlationId: invocation.correlationId,
              at: yield* Clock.currentTimeMillis,
            })
            yield* PubSub.publish(live.messages, appended.message)
            yield* PubSub.publish(live.threads, appended.thread)
            return appended.message
          }).pipe(Semaphore.withPermit(live.writes)),
      }),
      contribute(messagesList).impl({
        name: 'sqlite',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            yield* store.getThread(input.thread)
            const limit = input.limit ?? defaultPageSize
            // One extra row says whether another page exists without a COUNT.
            const rows = yield* store.listMessages({ thread: input.thread, cursor: input.cursor, order: input.order ?? 'asc', limit: limit + 1 })
            const messages = rows.slice(0, limit)
            const last = messages.at(-1)
            return { messages, next: rows.length > limit && last ? last.seq : null }
          }),
      }),
      contribute(messagesWatch).impl({
        name: 'sqlite',
        strength: 'default',
        run: input =>
          Stream.unwrap(
            Effect.gen(function* () {
              // Subscribe before reading the snapshot: a message committed before the read is in the snapshot and its
              // delta is dropped by seq; one committed after is only a delta.
              const changes = yield* PubSub.subscribe(live.messages)
              yield* store.getThread(input.thread)
              const after = input.cursor ?? 0
              const messages = yield* store.listMessages({ thread: input.thread, cursor: after, order: 'asc', limit: -1 })
              const cursor = Math.max(after, messages.at(-1)?.seq ?? 0)
              const invocation = yield* CurrentInvocation
              const watcherId = crypto.randomUUID()
              yield* Effect.acquireRelease(
                Effect.sync(() => live.presence.watch(input.thread, { watcherId, participant: toRef(invocation.participant) })),
                () => Effect.sync(() => live.presence.unwatch(input.thread, watcherId)),
              )
              // A seq jump means messages this process never published (another process wrote to the same database):
              // read them before the new one, so deltas stay contiguous and a resume cursor never skips one.
              const deltas = Stream.fromSubscription(changes).pipe(
                Stream.filter(message => message.thread === input.thread),
                Stream.mapAccumEffect(
                  () => cursor,
                  (last, message): Effect.Effect<readonly [number, ReadonlyArray<Message>], ThreadsStorageFailure> => {
                    if (message.seq <= last) return Effect.succeed([last, []])
                    if (message.seq === last + 1) return Effect.succeed([message.seq, [message]])
                    return Effect.map(store.listMessages({ thread: input.thread, cursor: last, order: 'asc', limit: message.seq - last }), missed => [
                      missed.at(-1)?.seq ?? last,
                      missed,
                    ])
                  },
                ),
                Stream.map((message): MessagesEvent => ({ _tag: 'Delta', message, cursor: message.seq })),
              )
              return Stream.concat(Stream.succeed<MessagesEvent>({ _tag: 'Snapshot', thread: input.thread, messages, cursor }), deltas)
            }),
          ),
      }),

      contribute(presenceGet).impl({
        name: 'actor',
        strength: 'default',
        run: input => Effect.map(store.getThread(input.thread), () => live.presence.read(input.thread)),
      }),
    ]
  }),
})
