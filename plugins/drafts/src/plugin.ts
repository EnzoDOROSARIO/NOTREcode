import { type EventBusShape, EventBuses, EventTopic } from '@maocode/events-bus'
import { contribute, CurrentInvocation, definePlugin, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { Clock, Effect, Result, Schema, Semaphore, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import type { Doc } from 'yjs'
import {
  type DraftEvent,
  DraftNotFound,
  draftsCreate,
  draftsGet,
  draftsList,
  draftsRemove,
  draftsSnapshot,
  DraftStorageFailure,
  type DraftSummary,
  draftsUpdate,
  draftsWatch,
  operations,
} from './contracts.ts'
import { defaultsOf, DraftsOptions, type DraftsOptions as DraftsOptionsType } from './settings.ts'
import { DraftDocuments } from './document.ts'
import { type DraftBounds, type DraftStore, makeStore, migrations } from './store.ts'

/**
 * The drafts plugin: shared drafts several people and agents co-edit, with Yjs as the CRDT (adopted, see the README and
 * plans/09-decisions.md). Every write is one CRDT update appended to a bounded log; the text itself is never merged by
 * this plugin, Yjs decides concurrent order from the update bytes.
 *
 * Setup needs the `SqlClient` the entry point provides and applies this plugin's migrations. The events-bus plugin, when
 * the entry point provides one, carries the change notices between processes; without it each process keeps its own bus
 * and a watcher reconciles from the store on reconnect.
 */

/** Rows one watcher reads per round; the loop keeps reading until the log has nothing after its cursor. */
const readBatch = 256

const boundsOf = (options: DraftsOptionsType): DraftBounds => ({
  maxCharacters: options.maxCharacters ?? defaultsOf.maxCharacters,
  maxLogUpdates: options.maxLogUpdates ?? defaultsOf.maxLogUpdates,
  maxDrafts: options.maxDrafts ?? defaultsOf.maxDrafts,
  maxUpdateBytes: options.maxUpdateBytes ?? defaultsOf.maxUpdateBytes,
  maxCachedDocuments: options.maxCachedDocuments ?? defaultsOf.maxCachedDocuments,
})

/**
 * The change feed. A notice carries an identity and a log position, never the bytes: a watcher reads the log it can
 * resume from, so a dropped notice costs a re-read, not a lost edit, and the bus table stays small.
 */
export const draftsTopicName = 'drafts.changes'

const DraftNotice = Schema.Struct({ draft: Schema.String, seq: Schema.Number, removed: Schema.Boolean })
export const draftsTopic = EventTopic.make({ name: draftsTopicName, schema: DraftNotice })

/** The bus for one database, kept across kernel reloads by the shared `SqlClient` (as the inbox does). */
const buses = new WeakMap<SqlClient.SqlClient, EventBusShape>()

const busFor = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const existing = buses.get(sql)
    if (existing !== undefined) return existing
    const created = yield* EventBuses.resolve(sql)
    const bus = buses.get(sql) ?? created
    buses.set(sql, bus)
    return bus
  })

const corrupt = (what: string) =>
  new DraftStorageFailure({
    message: `the draft ${what} is not valid CRDT data`,
    hint: 'read the draft with drafts.get, then remove and recreate it; the log for it is unusable',
  })

const exposures = exposeTools({
  name: 'drafts',
  entries: [
    {
      _tag: 'Tool',
      operation: draftsList.id,
      title: 'List shared drafts',
      cli: { capabilities: [] },
      render: {
        _tag: 'Table',
        rows: 'drafts',
        columns: [
          { label: 'ID', value: '{id}' },
          { label: 'TITLE', value: '{title}' },
          { label: 'CHARACTERS', value: '{characters}' },
          { label: 'SEQ', value: '{seq}' },
          { label: 'UPDATED', value: '{updatedAt|time}' },
        ],
        empty: 'No shared drafts.',
      },
    },
    {
      _tag: 'Tool',
      operation: draftsGet.id,
      title: 'Show a shared draft',
      cli: { positional: ['draftId'], capabilities: [] },
      complete: { draftId: { list: draftsList.id, rows: 'drafts' } },
      render: {
        _tag: 'Text',
        lines: [
          '{draft.title}',
          { status: '{seq} · {draft.characters} characters[[ · thread {draft.thread}]][[ · from message {draft.message}]]' },
          '',
          '{text}',
        ],
      },
    },
    { _tag: 'Tool', operation: draftsCreate.id, title: 'Create a shared draft', cli: { capabilities: [] } },
    {
      _tag: 'Tool',
      operation: draftsUpdate.id,
      title: 'Apply a co-editing edit',
      cli: { positional: ['draftId'], capabilities: [] },
      complete: { draftId: { list: draftsList.id, rows: 'drafts' } },
    },
    {
      _tag: 'Tool',
      operation: draftsSnapshot.id,
      title: 'Compact a shared draft',
      cli: { positional: ['draftId'], capabilities: [] },
      complete: { draftId: { list: draftsList.id, rows: 'drafts' } },
      render: { _tag: 'Text', lines: [{ status: 'seq {seq} · {removedUpdates} log rows folded into the snapshot' }] },
    },
    {
      _tag: 'Tool',
      operation: draftsRemove.id,
      title: 'Delete a shared draft',
      destructive: true,
      cli: { positional: ['draftId'], capabilities: [] },
      complete: { draftId: { list: draftsList.id, rows: 'drafts' } },
      render: { _tag: 'Text', lines: [{ status: 'removed {removed.id}' }] },
    },
    {
      _tag: 'Internal',
      operation: draftsWatch.id,
      reason: 'subscription: the co-editing views and `mao drafts watch` follow it; drafts.get returns the same state once',
    },
  ],
})

/**
 * One watcher's view: the document it mirrors, the log position it reached and the snapshot it opened on. Exported so a
 * test can drive a catch-up deterministically, without depending on when the bus delivers.
 */
export interface Follower {
  /** The first element of a watch: the whole state at the position it opened on. */
  readonly opened: DraftEvent
  /** Every log row after the position reached, as `Updated` events; a fresh `Snapshot` when those rows were folded. */
  readonly catchUp: () => Effect.Effect<ReadonlyArray<DraftEvent>, DraftNotFound | DraftStorageFailure>
}

/**
 * Opens a follower: reads the draft, mirrors it into a local document and remembers the log position to resume from.
 * `after` resumes from a caller's cursor; the snapshot is still the whole state, so the caller's view is replaced, not
 * replayed.
 */
export const makeFollower = (options: {
  readonly id: string
  readonly after: number | undefined
  readonly store: DraftStore
}): Effect.Effect<Follower, DraftNotFound | DraftStorageFailure> =>
  Effect.gen(function* () {
    const initial = yield* options.store.get(options.id)
    const state = DraftDocuments.state(initial.doc)
    const opened: DraftEvent = { _tag: 'Snapshot', draft: initial.summary, text: DraftDocuments.text(initial.doc), state, seq: initial.summary.seq }
    let cursor = Math.max(options.after ?? 0, initial.summary.seq)
    let local = DraftDocuments.empty()
    const restored = DraftDocuments.apply(local, state)
    if (Result.isFailure(restored)) return yield* Effect.fail(corrupt('snapshot'))
    let title = initial.summary.title
    let ended = false
    const replace = (current: { readonly summary: DraftSummary; readonly doc: Doc }) => {
      local.destroy()
      local = DraftDocuments.empty()
      const currentState = DraftDocuments.state(current.doc)
      const applied = DraftDocuments.apply(local, currentState)
      if (Result.isFailure(applied)) return undefined
      title = current.summary.title
      cursor = Math.max(cursor, current.summary.seq)
      return {
        _tag: 'Snapshot',
        draft: current.summary,
        text: DraftDocuments.text(current.doc),
        state: currentState,
        seq: current.summary.seq,
      } satisfies DraftEvent
    }
    const catchUp = (): Effect.Effect<ReadonlyArray<DraftEvent>, DraftNotFound | DraftStorageFailure> =>
      Effect.gen(function* () {
        if (ended) return []
        const head = yield* options.store.head(options.id)
        if (head === undefined) {
          ended = true
          return [{ _tag: 'Removed', draftId: options.id } satisfies DraftEvent]
        }
        // The rows this cursor needs are folded into the snapshot: a fresh snapshot replaces the client's view.
        if (cursor < head.compactedThrough) {
          const current = yield* options.store.get(options.id)
          const snapshot = replace(current)
          if (snapshot === undefined) return yield* Effect.fail(corrupt('snapshot'))
          return [snapshot]
        }
        const events: Array<DraftEvent> = []
        let rows = yield* options.store.updatesAfter({ id: options.id, cursor, limit: readBatch })
        while (rows.length > 0) {
          // The deltas only merge in log order, and one bad row fails the feed.
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- log order is the contract here
          for (const row of rows) {
            const applied = DraftDocuments.apply(local, row.update_base64)
            if (Result.isFailure(applied)) return yield* Effect.fail(corrupt('update'))
            title = DraftDocuments.title(local, title)
            events.push({ _tag: 'Updated', draftId: options.id, title, update: row.update_base64, text: DraftDocuments.text(local), seq: row.seq })
            cursor = row.seq
          }
          rows = yield* options.store.updatesAfter({ id: options.id, cursor, limit: readBatch })
        }
        return events
      })
    return { opened, catchUp }
  })

/** Follows one draft: subscribe first, then snapshot, then every log row after the position reached. */
const follow = (options: {
  readonly id: string
  readonly after: number | undefined
  readonly store: DraftStore
  readonly bus: EventBusShape
}): Stream.Stream<DraftEvent, DraftNotFound | DraftStorageFailure> =>
  Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before the snapshot: a write committed in between is in the snapshot or has a later log position.
      const subscription = yield* options.bus.subscribe(draftsTopic)
      const follower = yield* makeFollower({ id: options.id, after: options.after, store: options.store })
      const notices = subscription.pipe(
        Stream.filter(delivery => delivery._tag === 'Lagged' || delivery.value.draft === options.id),
        Stream.mapEffect(() => follower.catchUp()),
        Stream.flattenIterable,
      )
      return Stream.concat(Stream.succeed(follower.opened), notices).pipe(Stream.takeUntil(event => event._tag === 'Removed'))
    }),
  )

/**
 * Shared drafts over SQLite and Yjs. Setup needs the `SqlClient` the entry point provides and applies this plugin's
 * migrations; a reload rebuilds the document cache from the store.
 */
export const makeDraftsPlugin = (options: DraftsOptions = {}) =>
  definePlugin({
    id: 'drafts',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(DraftsOptions)(options)
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'drafts', migrations })
      const store = makeStore({ sql, bounds: boundsOf(settings) })
      const bus = yield* busFor(sql)
      const writes = yield* Semaphore.make(1)
      const serialized = <A, E, R>(effect: Effect.Effect<A, E, R>) => Semaphore.withPermit(writes)(effect)
      const announce = (notice: { readonly draft: string; readonly seq: number; readonly removed: boolean }) => bus.publish(draftsTopic, notice)

      return [
        contribute(draftsList).impl({
          name: 'sqlite',
          strength: 'default',
          run: input => Effect.map(store.list({ search: input.search, thread: input.thread, limit: input.limit ?? 50 }), drafts => ({ drafts })),
        }),
        contribute(draftsGet).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.map(store.get(input.draftId), ({ summary, doc }) => ({
              draft: summary,
              text: DraftDocuments.text(doc),
              state: DraftDocuments.state(doc),
              seq: summary.seq,
            })),
        }),
        contribute(draftsCreate).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            serialized(
              Effect.gen(function* () {
                const invocation = yield* CurrentInvocation
                const at = yield* Clock.currentTimeMillis
                const created = yield* store.create({
                  title: input.title,
                  text: input.text,
                  thread: input.thread,
                  message: input.message,
                  createdBy: invocation.participant.id,
                  at,
                })
                yield* announce({ draft: created.summary.id, seq: created.summary.seq, removed: false })
                return {
                  draft: created.summary,
                  text: input.text ?? '',
                  state: created.state,
                  seq: created.summary.seq,
                }
              }),
            ),
        }),
        contribute(draftsUpdate).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            serialized(
              Effect.gen(function* () {
                const at = yield* Clock.currentTimeMillis
                const applied = yield* store.applyUpdate({ id: input.draftId, update: input.update, at })
                yield* announce({ draft: input.draftId, seq: applied.seq, removed: false })
                return { draft: applied.summary, seq: applied.seq, compacted: applied.compacted }
              }),
            ),
        }),
        contribute(draftsSnapshot).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            serialized(
              Effect.gen(function* () {
                const compacted = yield* store.snapshot({ id: input.draftId })
                // A lagging watcher has to learn that its cursor fell into the folded range, or it would stay stale.
                yield* announce({ draft: input.draftId, seq: compacted.summary.seq, removed: false })
                return {
                  draft: compacted.summary,
                  text: compacted.text,
                  state: compacted.state,
                  seq: compacted.summary.seq,
                  compactedThrough: compacted.summary.compactedThrough,
                  removedUpdates: compacted.removedUpdates,
                }
              }),
            ),
        }),
        contribute(draftsRemove).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            serialized(
              Effect.gen(function* () {
                const removed = yield* store.remove({ id: input.draftId })
                yield* announce({ draft: removed.id, seq: removed.seq, removed: true })
                return { removed }
              }),
            ),
        }),
        contribute(draftsWatch).impl({
          name: 'sqlite',
          strength: 'default',
          run: input => follow({ id: input.draftId, after: input.after, store, bus }),
        }),
        whenLoaded(exposures),
      ]
    }),
  })

/** The drafts plugin with every bound at its default. */
export const draftsPlugin = makeDraftsPlugin()
