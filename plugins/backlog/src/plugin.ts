import { contribute, definePlugin, KernelHandle, withInvocation, whenLoaded } from '@maocode/kernel'
import { contributeUi } from '@maocode/docklayout/contracts'
import { exposeTools } from '@maocode/mcp/contracts'
import { reviewsAccept, reviewsMode, reviewsOpen, reviewsReject, reviewsRequestChanges } from '@maocode/reviews/contracts'
import { messagesSend } from '@maocode/threads/contracts'
import { workspacesIntegrate } from '@maocode/workspace-jj/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { Effect, type Layer, PubSub, Schedule, Schema, Stream } from 'effect'
import { FetchHttpClient, type HttpClient } from 'effect/http'
import { SqlClient } from 'effect/sql'
import {
  BacklogFailure,
  backlogClaim,
  backlogComment,
  backlogCreate,
  backlogDone,
  backlogGet,
  backlogList,
  backlogMove,
  backlogReconcile,
  backlogReady,
  backlogRelease,
  backlogRemove,
  backlogSources,
  backlogSplit,
  backlogStart,
  backlogSync,
  backlogTrackerFetch,
  backlogTrackerPush,
  backlogUpdate,
  backlogWatch,
  operations,
} from './contracts.ts'
import { makeBacklog } from './service.ts'
import { BacklogSettings } from './settings.ts'
import { makeStore, migrations } from './store.ts'
import { syncSource } from './sync.ts'
import { makeGithubTracker } from './trackers/github.ts'
import { makeLinearTracker, type ResolveSecret } from './trackers/linear.ts'

export interface BacklogPluginOptions extends BacklogSettings {
  /** Resolves `secret:ALIAS` tracker tokens; the runtime passes its Secrets service. */
  readonly resolveSecret?: ResolveSecret
  /** HTTP for API trackers (Linear). Default: the platform `fetch`. */
  readonly http?: Layer.Layer<HttpClient.HttpClient>
}

const exposures = exposeTools({
  name: 'backlog',
  entries: [
    ...[
      backlogList,
      backlogGet,
      backlogReady,
      backlogSplit,
      backlogCreate,
      backlogUpdate,
      backlogMove,
      backlogComment,
      backlogClaim,
      backlogRelease,
      backlogStart,
      backlogReconcile,
      backlogSync,
      backlogSources,
    ].map(operation => ({ _tag: 'Tool' as const, operation: operation.id })),
    { _tag: 'Tool' as const, operation: backlogRemove.id, destructive: true },
    {
      _tag: 'Internal' as const,
      operation: backlogDone.id,
      reason:
        "The done rule's attributed branch: a plugin that verified the work moves the item for the person accountable for it (task-collab); an agent never calls it directly.",
    },
  ],
})

const textOf = (parts: ReadonlyArray<{ readonly _tag: string }>) =>
  parts.flatMap(part => (part._tag === 'Text' && 'text' in part && typeof part.text === 'string' ? [part.text] : [])).join('\n')

/**
 * The backlog: items on a configurable board, claims so two agents never take the same item, item → thread + workspace
 * + agent run → review gate → done, `b:<id>` references, receipts, and two-way tracker sync (GitHub via `gh`, Linear).
 * Setup needs the `SqlClient` the entry point provides; the reviews, threads and runs seams are optional.
 */
export const backlogPlugin = (options: BacklogPluginOptions = {}) =>
  definePlugin({
    id: 'backlog',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const { resolveSecret, http, ...rest } = options
      const settings = yield* Schema.decodeUnknownEffect(BacklogSettings)(rest)
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'backlog', migrations })
      const backlog = yield* makeBacklog({ store: makeStore(sql), settings })
      const github = yield* makeGithubTracker
      const linear = yield* makeLinearTracker({ resolveSecret }).pipe(Effect.provide(http ?? FetchHttpClient.layer))
      const sources = settings.sources ?? []

      const sync = (only: string | undefined) =>
        Effect.gen(function* () {
          const chosen = sources.filter(source => only === undefined || source.id === only)
          if (only !== undefined && chosen.length === 0)
            return yield* new BacklogFailure({
              message: `no tracker source "${only}"`,
              hint: `configure it under plugins.builtin.backlog.config.sources, or use one of: ${sources.map(source => source.id).join(', ') || 'none'}`,
            })
          return yield* Effect.forEach(chosen, source => syncSource(backlog, source))
        })

      const reconcile = (withSources: boolean) =>
        Effect.gen(function* () {
          const local = yield* backlog.reconcileRuns
          const synced = withSources ? yield* sync(undefined) : []
          return { runs: local.runs, expired: local.expired, sources: synced }
        }).pipe(Effect.withSpan('backlog reconcile'))

      if (settings.pollMinutes !== undefined) {
        // Through the kernel, as an automation: guards, budgets and observers see the scheduled reconcile like any call.
        const handle = yield* KernelHandle
        const poll = Effect.flatMap(handle.ready, kernel =>
          kernel
            .invoke(backlogReconcile, {})
            .pipe(withInvocation({ participant: { id: 'automation:backlog-poll', kind: 'automation' }, scope: {}, correlationId: 'backlog-poll' })),
        )
        yield* Effect.forkScoped(
          poll.pipe(
            Effect.catchCause(cause => Effect.logWarning('backlog: a scheduled reconcile failed; the next one retries', { cause: String(cause) })),
            Effect.repeat(Schedule.spaced(`${settings.pollMinutes} minutes`)),
          ),
        )
      }

      const logged = (what: string) =>
        Effect.catchCause((cause: unknown) => Effect.logWarning(`backlog: ${what}; the observed operation is unaffected`, { cause: String(cause) }))

      return [
        contribute(backlogList).impl({ name: 'sqlite', strength: 'default', run: backlog.list }),
        contribute(backlogGet).impl({ name: 'sqlite', strength: 'default', run: input => backlog.get(input.id) }),
        contribute(backlogReady).impl({ name: 'sqlite', strength: 'default', run: backlog.ready }),
        contribute(backlogSplit).impl({ name: 'sqlite', strength: 'default', run: backlog.split }),
        contribute(backlogCreate).impl({ name: 'sqlite', strength: 'default', run: backlog.create }),
        contribute(backlogUpdate).impl({ name: 'sqlite', strength: 'default', run: backlog.update }),
        contribute(backlogMove).impl({ name: 'sqlite', strength: 'default', run: backlog.moveTo }),
        contribute(backlogDone).impl({ name: 'sqlite', strength: 'default', run: backlog.doneOnBehalf }),
        contribute(backlogComment).impl({ name: 'sqlite', strength: 'default', run: backlog.comment }),
        contribute(backlogRemove).impl({ name: 'sqlite', strength: 'default', run: backlog.remove }),
        contribute(backlogClaim).impl({ name: 'sqlite', strength: 'default', run: backlog.claim }),
        contribute(backlogRelease).impl({ name: 'sqlite', strength: 'default', run: backlog.release }),
        contribute(backlogStart).impl({ name: 'default', strength: 'default', run: backlog.start }),
        contribute(backlogReconcile).impl({ name: 'default', strength: 'default', run: input => reconcile(input.sources !== false) }),
        contribute(backlogSync).impl({ name: 'default', strength: 'default', run: input => sync(input.source) }),
        contribute(backlogSources).impl({
          name: 'sqlite',
          strength: 'default',
          run: () =>
            Effect.map(backlog.store.sourceState(), state =>
              sources.map(source => ({ source, lastSync: state.get(source.id)?.last_sync ?? null, lastError: state.get(source.id)?.last_error ?? null })),
            ),
        }),
        contribute(backlogWatch).impl({
          name: 'pubsub',
          strength: 'default',
          run: () =>
            Stream.unwrap(
              Effect.gen(function* () {
                const subscription = yield* PubSub.subscribe(backlog.changes)
                return Stream.concat(Stream.succeed({ _tag: 'Subscribed' as const }), Stream.fromSubscription(subscription))
              }),
            ),
        }),
        contribute(backlogTrackerFetch).impl({ name: 'github', match: { keys: ['github'] }, run: input => github.fetch(input.source) }),
        contribute(backlogTrackerPush).impl({ name: 'github', match: { keys: ['github'] }, run: input => github.push(input.source, input.key, input.change) }),
        contribute(backlogTrackerFetch).impl({ name: 'linear', match: { keys: ['linear'] }, run: input => linear.fetch(input.source) }),
        contribute(backlogTrackerPush).impl({ name: 'linear', match: { keys: ['linear'] }, run: input => linear.push(input.source, input.key, input.change) }),
        // Dogfooding F9: `review accept --integrate` moved `main` to an attempt with `(no description set)`.
        whenLoaded(
          contribute(workspacesIntegrate).prepare({
            name: 'item-description',
            map: input =>
              input.description !== undefined
                ? Effect.succeed(input)
                : backlog.store.byLink('thread', input.thread).pipe(
                    Effect.map(items => {
                      const item = items.find(each =>
                        each.links.some(link => link.type === 'thread' && link.target === input.thread && link.relation === 'attempt'),
                      )
                      return item === undefined ? input : { ...input, description: `b:${item.id} ${item.title}` }
                    }),
                    Effect.orElseSucceed(() => input),
                  ),
          }),
        ),
        // Item runs always end in a review unless config says `reviewMode: off`: the gate is raised for their threads only.
        whenLoaded(
          contribute(reviewsMode).finalize({
            name: 'item-runs',
            map: (output, input) =>
              output.mode !== 'off' || (settings.reviewMode ?? 'human') === 'off'
                ? Effect.succeed(output)
                : backlog.store.byLink('thread', input.threadId).pipe(
                    Effect.map(items =>
                      items.some(item => item.links.some(link => link.type === 'thread' && link.target === input.threadId && link.relation === 'attempt'))
                        ? { mode: settings.reviewMode ?? 'human' }
                        : output,
                    ),
                    Effect.orElseSucceed(() => output),
                  ),
          }),
        ),
        whenLoaded(
          contribute(reviewsOpen).observe({
            name: 'item-review',
            tap: event =>
              event._tag === 'Succeeded' && event.output._tag === 'Gated'
                ? backlog
                    .onReviewOpened({ threadId: event.input.threadId, runId: event.input.runId, reviewId: event.output.reviewId })
                    .pipe(logged('a review did not move its item'))
                : Effect.void,
          }),
        ),
        ...(
          [
            [reviewsAccept, 'accepted'],
            [reviewsRequestChanges, 'changes-requested'],
            [reviewsReject, 'rejected'],
          ] as const
        ).map(([operation, decision]) =>
          whenLoaded(
            contribute(operation).observe({
              name: 'item-decision',
              tap: event =>
                event._tag === 'Succeeded'
                  ? backlog
                      .onReviewDecided({
                        threadId: event.output.threadId,
                        runId: event.output.runId,
                        reviewId: event.output.id,
                        decision,
                        note: event.output.note,
                        integration: event.output.integration,
                      })
                      .pipe(logged('a review decision did not move its item'))
                  : Effect.void,
            }),
          ),
        ),
        whenLoaded(
          contribute(messagesSend).observe({
            name: 'item-refs',
            tap: event =>
              event._tag === 'Succeeded'
                ? backlog.onMessage({ thread: event.output.thread, text: textOf(event.output.parts) }).pipe(logged('b: references were not linked'))
                : Effect.void,
          }),
        ),
        whenLoaded(exposures),
        // A dockable panel (sandboxed frame): it reads readiness through the same operation, nothing else.
        contributeUi({
          plugin: 'backlog',
          entries: [
            {
              _tag: 'PanelKind',
              plugin: 'backlog',
              id: 'backlog.ready',
              title: 'Ready work',
              icon: 'list-checks',
              multiple: false,
              source: { _tag: 'Frame', path: 'ui/ready.html' },
            },
          ],
        }),
      ]
    }),
  })
