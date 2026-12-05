import { contributeUi } from '@maocode/runtime-contracts/ui'
import { serveUiFolder } from '@maocode/docklayout/serve-ui'
import { EventBus, type EventBusShape, EventTopic } from '@maocode/events-bus'
import { contribute, CurrentInvocation, definePlugin, Kernel, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Clock, Effect, Option, Path, Ref, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  operations,
  presenceChanged,
  PresenceDenied,
  PresenceInputInvalid,
  presenceLeave,
  presenceList,
  type PresenceView,
  presenceSetVisibility,
  presenceVisibility,
  presenceWatch,
  type Watcher,
  type WatcherKind,
} from './contracts.ts'
import { PresenceOptions, type PresenceSettings, settingsOf } from './settings.ts'
import { type LeaseRow, type LeaseStore, makeLeaseStore } from './store.ts'

/**
 * Presence leases over SQLite. Nothing happens at setup but resolving the bus: the table is created by the first
 * presence call, heartbeats renew one row in place, and expired rows go when a read or a heartbeat meets them.
 * Changes (a lease started, left or expired) are announced on the events bus, so `presence.changed` followers in
 * every process sharing it re-read; a renewal announces nothing.
 */

const PresenceNotice = Schema.Struct({ thread: Schema.String })
export const presenceTopic = EventTopic.make({ name: 'presence.changes', schema: PresenceNotice })

const defaultSession = 'default'

/** The fields of a `runs.list` row this plugin reads; the runs plugin owns the rest. */
const ActiveRuns = Schema.Array(Schema.Struct({ runId: Schema.String, kind: Schema.String, createdAt: Schema.Number, updatedAt: Schema.Number }))
const decodeRuns = Schema.decodeUnknownOption(ActiveRuns)
const activeStates = ['running', 'waitingApproval', 'waiting']

/** The fields of a `presence.get` answer (threads plugin) this plugin reads. */
const decodeSubscribers = Schema.decodeUnknownOption(
  Schema.Struct({ watchers: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String, installation: Schema.NullOr(Schema.String) })) }),
)

/** Watchers that make a thread attended: people, not agents or services. */
const peopleKinds: ReadonlySet<WatcherKind> = new Set(['human', 'device', 'peer'])

/** The fields of a `participants.resolve` answer this plugin reads: the name to show for a participant. */
const decodeProfiles = Schema.decodeUnknownOption(Schema.Struct({ profiles: Schema.Array(Schema.Struct({ participant: Schema.String, name: Schema.String })) }))

/** What a watcher is, from the identity the kernel resolved for the call. */
const kindOf = (who: { readonly id: string; readonly kind: string; readonly installation?: string | null | undefined }): WatcherKind => {
  if (who.kind === 'agent') return 'agent'
  if (who.installation !== undefined && who.installation !== null) return 'peer'
  if (who.id.startsWith('did:')) return 'device'
  if (who.kind === 'human') return 'human'
  return 'service'
}

const exposures = exposeTools({
  name: 'presence',
  entries: [
    {
      _tag: 'Tool',
      operation: presenceList.id,
      title: 'Who is watching a thread',
      cli: { positional: ['thread'], capabilities: [] },
      render: {
        _tag: 'Text',
        lines: [
          '{watching} watching {thread} · {state}',
          {
            each: 'watchers',
            lines: ['{participant} · {kind} via {via}[[ · run {runId}]] · since {since|time} · seen {ageMillis} ms ago{stale|yes: · stale}'],
            empty: 'Nobody is watching.',
          },
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: presenceWatch.id,
      title: 'Announce that you are watching a thread',
      cli: { positional: ['thread'], capabilities: [] },
      render: {
        _tag: 'Text',
        lines: ['{watching} watching {thread}{joined|yes: · joined}', { status: 'heartbeat every {heartbeatMillis} ms; a lease lasts {ttlMillis} ms' }],
      },
    },
    {
      _tag: 'Tool',
      operation: presenceLeave.id,
      title: 'Stop watching a thread',
      cli: { positional: ['thread'], capabilities: [] },
      render: { _tag: 'Text', lines: [{ status: '{left|yes:left}{left|no:was not watching} {thread}' }] },
    },
    {
      _tag: 'Tool',
      operation: presenceSetVisibility.id,
      title: 'Show or hide where you are in the threads you watch',
      cli: { capabilities: [] },
      render: { _tag: 'Text', lines: ['where you are: {where|yes:shared}{where|no:hidden}'] },
    },
    {
      _tag: 'Tool',
      operation: presenceVisibility.id,
      title: 'Whether you share where you are',
      cli: { capabilities: [] },
      render: { _tag: 'Text', lines: ['where you are: {where|yes:shared}{where|no:hidden}'] },
    },
    {
      _tag: 'Internal',
      operation: presenceChanged.id,
      reason: 'subscription: the thread header chip and live clients follow it; presence.list is the exposed read and tools are unary calls',
    },
  ],
})

/** The `ui/` folder next to `src/`, served to the page through `ui.module`. */
const uiRoot = Effect.gen(function* () {
  const path = yield* Path.Path
  return path.resolve(yield* path.fromFileUrl(new URL('..', import.meta.url)))
})

const leaseWatcher = (row: LeaseRow, options: { readonly now: number; readonly staleAfterMillis: number }): Watcher => {
  const ageMillis = Math.max(0, options.now - row.seen_at)
  return {
    participant: row.participant,
    kind: row.kind,
    via: row.via,
    session: row.session,
    name: row.name,
    runId: row.run_id,
    focus: row.focus_panel === null ? null : { panel: row.focus_panel, anchor: row.focus_anchor },
    source: 'lease',
    since: row.since,
    seenAt: row.seen_at,
    ageMillis,
    stale: ageMillis >= options.staleAfterMillis,
  }
}

const makePresence = (options: {
  readonly settings: PresenceSettings
  readonly store: LeaseStore
  readonly bus: EventBusShape
  readonly lastSweep: Ref.Ref<number>
}) => {
  const { settings, store, bus } = options
  const announce = (thread: string) => bus.publish(presenceTopic, { thread })

  const threadOf = (thread: string | undefined) =>
    Effect.gen(function* () {
      if (thread !== undefined) return thread
      const scoped = (yield* CurrentInvocation).scope.thread
      if (scoped !== undefined) return scoped
      return yield* new PresenceInputInvalid({
        message: 'no thread given',
        hint: 'Pass the thread id (`mao presence list <thread>`); only a call made inside a thread defaults to it.',
      })
    })

  /**
   * Presence follows the thread's read right without depending on the members plugin: it asks `threads.get` as the
   * caller, which the members guards (when loaded) refuse on a private thread. Only a refusal denies: no threads
   * plugin, or a thread this installation does not hold (a peer's), leaves presence open like the thread itself.
   * Answers whether the threads plugin is loaded, so a read asks it for its subscriptions only when it can answer.
   */
  const guard = (thread: string) =>
    Effect.flatMap(Effect.service(Kernel), kernel =>
      kernel.invokeEncoded('threads.get', { thread }).pipe(
        Effect.as(true),
        Effect.catch(error => {
          if (error._tag === 'OperationDenied')
            return Effect.fail(
              new PresenceDenied({
                thread,
                reason: error.reason,
                hint: 'Ask someone who can share the thread to grant you read access (`mao threads share <thread> --with <you>`).',
              }),
            )
          return Effect.succeed(!(error._tag === 'ResolutionError' && error.kind === 'UnknownOperation'))
        }),
      ),
    )

  /** The threads plugin's process-local `messages.watch` subscribers (`presence.get`, an internal operation). */
  const subscribers = (thread: string, threadsLoaded: boolean) =>
    threadsLoaded
      ? Effect.flatMap(Effect.service(Kernel), kernel =>
          kernel.invokeEncoded('presence.get', { thread }).pipe(
            Effect.map(output => {
              const decoded = decodeSubscribers(output)
              return decoded._tag === 'Some' ? decoded.value.watchers : []
            }),
            Effect.catch(() => Effect.succeed([])),
          ),
        )
      : Effect.succeed([])

  const activeRuns = (thread: string) =>
    settings.includeRuns
      ? Effect.flatMap(Effect.service(Kernel), kernel =>
          kernel.invokeEncoded('runs.list', { threadId: thread, states: activeStates, limit: settings.maxWatchers }).pipe(
            Effect.map(output => {
              const decoded = decodeRuns(output)
              return decoded._tag === 'Some' ? decoded.value : []
            }),
            // No runs plugin, or a runs.list this caller may not read: no agent watchers, never a broken presence.
            Effect.catch(() => Effect.succeed([])),
          ),
        )
      : Effect.succeed([])

  const expireThread = (thread: string, now: number) => Effect.flatMap(store.expire({ thread, now }), removed => (removed > 0 ? announce(thread) : Effect.void))

  /**
   * The display names of the watchers whose lease carries none. A guest is `guest:<invite>:<n>` in the transport and
   * `Bea` to the people in the thread, so the chip and every caret label read the name here instead of showing a
   * credential. The read decorates a lease that already exists: a server without the participants plugin, or a caller
   * that may not read profiles, keeps the raw id — the same fallback a caret has without a profile
   * (`apps/web/src/web/views/cursor-overlay.ts`). Presence itself never fails over a name.
   */
  const withNames = (watchers: ReadonlyArray<Watcher>) =>
    Effect.gen(function* () {
      const ids = [...new Set(watchers.flatMap(watcher => (watcher.name === null ? [watcher.participant] : [])))]
      if (ids.length === 0) return watchers
      const kernel = yield* Effect.service(Kernel)
      const decoded = yield* kernel.invokeEncoded('participants.resolve', { ids }).pipe(
        Effect.flatMap(answer => Effect.fromOption(decodeProfiles(answer))),
        Effect.match({
          onFailure: () => Option.none<ReadonlyArray<{ readonly participant: string; readonly name: string }>>(),
          onSuccess: answer => Option.some(answer.profiles),
        }),
      )
      if (Option.isNone(decoded)) return watchers
      const names = new Map(decoded.value.map(profile => [profile.participant, profile.name] as const))
      return watchers.map(watcher => {
        const name = watcher.name === null ? names.get(watcher.participant) : undefined
        return name === undefined ? watcher : { ...watcher, name }
      })
    })

  /** At most once per `sweepEveryMillis`, a heartbeat also clears every other thread's expired leases. */
  const sweepIfDue = (now: number) =>
    Effect.gen(function* () {
      const due = yield* Ref.modify(options.lastSweep, last => (now - last >= settings.sweepEveryMillis ? [true, now] : [false, last]))
      if (!due) return
      const threads = yield* store.sweep(now)
      yield* Effect.forEach(threads, announce, { discard: true })
      yield* Effect.annotateCurrentSpan({ threads: threads.length })
    }).pipe(Effect.withSpan('presence sweep'))

  const read = (thread: string, now: number, threadsLoaded: boolean) =>
    Effect.gen(function* () {
      const [rows, runs, subscribed] = yield* Effect.all(
        [store.live({ thread, now, limit: settings.maxWatchers }), activeRuns(thread), subscribers(thread, threadsLoaded)],
        { concurrency: 3 },
      )
      const leases = rows.map(row => leaseWatcher(row, { now, staleAfterMillis: settings.staleAfterMillis }))
      const announced = new Set(leases.flatMap(lease => (lease.runId === null ? [] : [lease.runId])))
      const fromRuns = runs
        .filter(run => !announced.has(run.runId))
        .map((run): Watcher => ({
          participant: `run:${run.runId}`,
          kind: 'agent',
          via: 'agent',
          session: run.runId,
          name: run.kind,
          runId: run.runId,
          focus: null,
          source: 'run',
          since: run.createdAt,
          seenAt: run.updatedAt,
          ageMillis: Math.max(0, now - run.updatedAt),
          stale: false,
        }))
      const subscribedIds = new Set(subscribed.map(ref => ref.id))
      // Only a fresh lease outranks a subscription: a stale one is a view that stopped heartbeating, not a view that left.
      const leased = new Set(leases.filter(lease => !lease.stale).map(lease => lease.participant))
      // A subscriber that also heartbeats is listed once, by its lease (which knows how and since when).
      const fromSubscriptions = [...new Map(subscribed.filter(ref => !leased.has(ref.id)).map(ref => [ref.id, ref])).values()].map((ref): Watcher => ({
        participant: ref.id,
        kind: kindOf(ref),
        via: 'other',
        session: 'subscription',
        name: null,
        runId: null,
        focus: null,
        source: 'subscription',
        since: now,
        seenAt: now,
        ageMillis: 0,
        stale: false,
      }))
      // A stale lease whose holder still has the view open is shown once, as that subscription.
      const shownLeases = leases.filter(lease => !lease.stale || !subscribedIds.has(lease.participant))
      const all = yield* withNames([...shownLeases, ...fromSubscriptions, ...fromRuns])
      // Hiding where is per participant and per server, and it never hides who: the lease and its kind stay listed.
      const hidden = yield* store.hidden([...new Set(all.map(watcher => watcher.participant))])
      const masked = all.map(watcher => (watcher.focus !== null && hidden.has(watcher.participant) ? { ...watcher, focus: null } : watcher))
      return {
        thread,
        state: masked.some(watcher => !watcher.stale && peopleKinds.has(watcher.kind)) ? 'attended' : 'unattended',
        watching: new Set(masked.map(watcher => watcher.participant)).size,
        watchers: masked.slice(0, settings.maxWatchers),
        heartbeatMillis: settings.heartbeatMillis,
        ttlMillis: settings.ttlMillis,
      } satisfies PresenceView
    })

  const list = (thread: string) =>
    Effect.gen(function* () {
      const threadsLoaded = yield* guard(thread)
      const now = yield* Clock.currentTimeMillis
      yield* expireThread(thread, now)
      return yield* read(thread, now, threadsLoaded)
    })

  const watch = (input: typeof presenceWatch.input.Type) =>
    Effect.gen(function* () {
      const thread = yield* threadOf(input.thread)
      const threadsLoaded = yield* guard(thread)
      const participant = (yield* CurrentInvocation).participant
      const kind = kindOf(participant)
      const now = yield* Clock.currentTimeMillis
      const session = input.session ?? defaultSession
      yield* sweepIfDue(now)
      yield* expireThread(thread, now)
      const joined = yield* store.beat({
        thread,
        participant: participant.id,
        session,
        kind,
        via: input.via ?? (kind === 'agent' ? 'agent' : kind === 'peer' ? 'peer' : 'other'),
        name: input.name ?? null,
        runId: input.runId ?? null,
        focus: input.focus,
        now,
        expiresAt: now + settings.ttlMillis,
      })
      // A join and a move are presence changes; a plain renewal is not.
      if (joined.joined || joined.focusChanged) yield* announce(thread)
      return { ...(yield* read(thread, now, threadsLoaded)), joined: joined.joined, self: { participant: participant.id, session } }
    })

  const leave = (input: typeof presenceLeave.input.Type) =>
    Effect.gen(function* () {
      const thread = yield* threadOf(input.thread)
      yield* guard(thread)
      const participant = (yield* CurrentInvocation).participant
      const left = yield* store.leave({ thread, participant: participant.id, session: input.session ?? defaultSession })
      if (left) yield* announce(thread)
      return { thread, left }
    })

  /** The caller's "hide where I am" preference, server-side so it holds across tabs and devices. */
  const visibility = () =>
    Effect.gen(function* () {
      const participant = (yield* CurrentInvocation).participant
      return { where: yield* store.sharesWhere(participant.id) }
    })

  const setVisibility = (input: { readonly where: boolean }) =>
    Effect.gen(function* () {
      const participant = (yield* CurrentInvocation).participant
      yield* store.setSharesWhere({ participant: participant.id, where: input.where })
      return { where: input.where }
    })

  /**
   * Subscribe first, then the snapshot: a change committed in between is in the snapshot or triggers a re-read. The
   * snapshot is produced when its element is pulled, not when the stream is unwrapped: the caller's first pull is what
   * opened the subscription, so a join right after it is still seen.
   */
  const changed = (thread: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* guard(thread)
        const notices = yield* bus.subscribe(presenceTopic)
        const first = Stream.fromEffect(list(thread))
        const updates = notices.pipe(
          Stream.filter(delivery => delivery._tag === 'Lagged' || delivery.value.thread === thread),
          Stream.mapEffect(() => list(thread)),
        )
        return Stream.concat(first, updates)
      }),
    )

  return { list, watch, leave, changed, threadOf, visibility, setVisibility }
}

/** Presence leases, the "N watching" chip in the thread header and the bus notices for live followers. */
export const makePresencePlugin = (options: PresenceOptions = {}) =>
  definePlugin({
    id: 'presence',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = settingsOf(yield* Schema.decodeUnknownEffect(PresenceOptions)(options))
      const sql = yield* SqlClient.SqlClient
      const store = yield* makeLeaseStore(sql)
      const bus = yield* EventBus
      const presence = makePresence({ settings, store, bus, lastSweep: yield* Ref.make(Number.NEGATIVE_INFINITY) })

      const ui = settings.panel
        ? [
            yield* serveUiFolder({ plugin: 'presence', root: yield* uiRoot }),
            contributeUi({
              plugin: 'presence',
              entries: [
                {
                  _tag: 'SlotItem',
                  plugin: 'presence',
                  slot: 'thread.header.actions',
                  id: 'presence.watching',
                  title: 'Watching',
                  source: { _tag: 'Module', path: 'ui/watching.js' },
                },
              ],
            }),
          ]
        : []

      return [
        contribute(presenceWatch).impl({ name: 'sqlite', strength: 'default', run: presence.watch }),
        contribute(presenceList).impl({ name: 'sqlite', strength: 'default', run: input => Effect.flatMap(presence.threadOf(input.thread), presence.list) }),
        contribute(presenceLeave).impl({ name: 'sqlite', strength: 'default', run: presence.leave }),
        contribute(presenceChanged).impl({ name: 'sqlite', strength: 'default', run: input => presence.changed(input.thread) }),
        contribute(presenceVisibility).impl({ name: 'sqlite', strength: 'default', run: presence.visibility }),
        contribute(presenceSetVisibility).impl({ name: 'sqlite', strength: 'default', run: presence.setVisibility }),
        whenLoaded(exposures),
        ...ui,
      ]
    }),
  })

export const presencePlugin = makePresencePlugin()
