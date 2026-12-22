import { encodedOperation, type TransportClient } from '@notrecode/transport/client'
import { Effect, Option, Schema, Stream } from 'effect'
import { shouldShare, type SharedPresence } from './composer-cursors.ts'
import type { ComposerReports, SharedComposerClient } from './shared-composer.ts'
import type { DraftField } from './draft-field.ts'

/**
 * The gate between the thread composer and the shared-draft binder (plan invite-collab C7/H1): it follows
 * `presence.changed` until two people watch the thread, and only then loads the binder — with the sync code and Yjs. Until
 * that answer the field is the page's own local composer, and a server without presence never loads the binder (with
 * `composer: 'off'` the plugin contributes no binder item at all).
 *
 * Presence is optional for drafts, so its answer is read by id and decoded here rather than imported from the presence
 * plugin: a server without it leaves the field local.
 */

const PresenceAnswer = Schema.Struct({
  watchers: Schema.Array(
    Schema.Struct({
      participant: Schema.String,
      kind: Schema.String,
      name: Schema.NullOr(Schema.String),
      stale: Schema.Boolean,
    }),
  ),
})

/** Retry interval when following presence fails (a dropped connection, a server restart, a lost grant). */
const retryMillis = 5_000

/** The server has no `presence.changed` in this generation: its plugin is off, and only a new generation can add it. */
const presenceMissing = Schema.is(
  Schema.Union([Schema.Struct({ kind: Schema.Literal('UnknownOperation') }), Schema.Struct({ _tag: Schema.Literal('UnknownOperation') })]),
)

/** The page's client as the gate uses it: presence follows, and the kernel generations that may register presence. */
export type PresenceGateClient = SharedComposerClient & Pick<TransportClient, 'generations'>

const presenceChanged = encodedOperation('presence.changed', 'subscription')

const followPresence = (client: SharedComposerClient, thread: string): Stream.Stream<SharedPresence, unknown> =>
  client.stream(presenceChanged, { thread }).pipe(Stream.mapEffect(answer => Schema.decodeUnknownEffect(PresenceAnswer)(answer)))

/** Follows presence until two people watch the thread, then answers the view that bound it (its names label carets). */
const waitForCompany = Effect.fn('for company wait')(function* (options: {
  readonly presenceOf: (thread: string) => Stream.Stream<SharedPresence, unknown>
  readonly generations: Stream.Stream<unknown>
  readonly threadId: string
  readonly self: string
}) {
  while (true) {
    const outcome = yield* options.presenceOf(options.threadId).pipe(
      Stream.filter(answer => shouldShare(answer.watchers, options.self)),
      Stream.runHead,
      Effect.map(company => ({ company, missing: false })),
      // Presence is a hint: any failure leaves the field local and follows again later.
      Effect.catch(error => Effect.succeed({ company: Option.none<SharedPresence>(), missing: presenceMissing(error) })),
    )
    if (Option.isSome(outcome.company)) return outcome.company.value
    if (!outcome.missing) {
      yield* Effect.sleep(retryMillis)
      continue
    }
    // The first element is the generation that just answered; the next one is the first that may register presence.
    yield* options.generations.pipe(Stream.drop(1), Stream.runHead)
  }
})

export interface BindWhenSharedOptions {
  readonly client: PresenceGateClient
  readonly threadId: string
  readonly field: DraftField
  /** The caret container; the binder finds it next to the field when omitted. */
  readonly container?: HTMLElement | null | undefined
  readonly report: ComposerReports
  /** Test seam; defaults to `presence.changed` on the client. */
  readonly presenceOf?: (thread: string) => Stream.Stream<SharedPresence, unknown>
  readonly session?: string
}

/**
 * Waits for a second person in the thread, then hands the field to the binder for as long as it is mounted. Never
 * succeeds: the composer is the page's for the thread's lifetime.
 */
export const bindWhenShared = Effect.fn('bind when shared')(function* (options: BindWhenSharedOptions) {
  const presenceOf = options.presenceOf ?? ((thread: string) => followPresence(options.client, thread))
  const company = yield* waitForCompany({
    presenceOf,
    generations: options.client.generations,
    threadId: options.threadId,
    self: options.client.participant.id,
  })
  const { bindSharedComposer } = yield* Effect.promise(() => import('./shared-composer.ts'))
  return yield* bindSharedComposer({
    client: options.client,
    threadId: options.threadId,
    field: options.field,
    container: options.container,
    report: options.report,
    session: options.session,
    company,
  })
})
