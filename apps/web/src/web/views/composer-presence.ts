import { Effect, Queue, Schema, Stream } from 'effect'
import { KernelClient } from '../kernel-client.ts'
import { shouldShare, type SharedPresence } from './composer-cursors.ts'
import type { SharedComposerClient } from './shared-composer.ts'
import { type DraftField, composerFieldIn } from './composer-field.ts'

/**
 * The gate between the thread composer and the shared-draft binder (plan invite-collab C7/H1): it reads
 * `presence.list` until two people watch the thread, and only then loads the binder — with the drafts contract, the sync
 * code and Yjs. Until that answer the field is the page's own local composer, and a server without presence, without
 * drafts, or with `composer: 'off'` never loads the binder at all.
 */

const PresenceAnswer = Schema.Struct({
  heartbeatMillis: Schema.Number,
  watchers: Schema.Array(
    Schema.Struct({
      participant: Schema.String,
      kind: Schema.String,
      name: Schema.NullOr(Schema.String),
      stale: Schema.Boolean,
    }),
  ),
})

/** Below this the poll would spin on a server that answers a zero heartbeat; presence renews on its own cadence. */
const minimumPollMillis = 500

/** Retry interval when presence itself fails (a server without the plugin, a lost grant): still worth checking again. */
const retryMillis = 5_000

const readPresence = (client: SharedComposerClient, thread: string): Effect.Effect<SharedPresence, unknown> =>
  client.invokeById('presence.list', { thread }).pipe(Effect.flatMap(answer => Schema.decodeUnknownEffect(PresenceAnswer)(answer)))

/** Re-reads presence until two people watch the thread, then answers the view that bound it (its names label carets). */
const waitForCompany = (options: {
  readonly presenceOf: (thread: string) => Effect.Effect<SharedPresence, unknown>
  readonly threadId: string
  readonly self: string
}) =>
  Effect.gen(function* () {
    while (true) {
      const answer = yield* options.presenceOf(options.threadId).pipe(
        // Presence is a hint: any failure (absent plugin, lost read) leaves the field local and asks again later.
        Effect.catch(() => Effect.succeed(undefined)),
      )
      if (answer !== undefined && shouldShare(answer.watchers, options.self)) return answer
      yield* Effect.sleep(answer === undefined ? retryMillis : Math.max(minimumPollMillis, answer.heartbeatMillis))
    }
  })

export interface BindWhenSharedOptions<Message> {
  readonly client: SharedComposerClient
  readonly threadId: string
  readonly field: DraftField
  /** The shell's caret container; the binder finds it next to the field when omitted. */
  readonly container?: HTMLElement | null | undefined
  /** The page message that records the field's text (`Message.UpdatedDraft`). */
  readonly updated: (value: { readonly value: string }) => Message
  /** The page message for the draft's revision the field shows (`shared-composer.ts`). */
  readonly revision?: ((revision: { readonly draftId: string; readonly seq: number }) => Message) | undefined
  /** The page message for another person's edit of the draft. */
  readonly edited?: ((edit: { readonly participant: string; readonly at: number }) => Message) | undefined
  readonly emit: (message: Message) => void
  /** Test seam; defaults to `presence.list` on the client. */
  readonly presenceOf?: (thread: string) => Effect.Effect<SharedPresence, unknown>
  readonly session?: string
}

/**
 * The mount's stream, built here so the entry chunk holds none of it: the composer's messages reach the page from the
 * binder's `emit`. The gate loads before the page's connection is awaited, and nothing heavy loads before the gate finds
 * a second person.
 */
export const compose = <Message>(options: {
  /** The composer's caret container (H1's keyed div): the binder draws the carets in it and types in its form's field. */
  readonly element: Element
  readonly threadId: string
  readonly updated: (value: { readonly value: string }) => Message
  readonly revision: (revision: { readonly draftId: string; readonly seq: number }) => Message
  readonly edited: (edit: { readonly participant: string; readonly at: number }) => Message
}) =>
  Stream.callback<Message, never, KernelClient>(queue =>
    Effect.gen(function* () {
      // The element is the shell's caret container inside the composer form; without a field there is nothing to share.
      const container = options.element instanceof HTMLElement ? options.element : null
      const form = container?.closest('form')
      const field = form === null || form === undefined ? null : composerFieldIn(form)
      if (container === null || field === null || field === undefined) return yield* Effect.never
      const client = yield* KernelClient
      return yield* bindWhenShared({
        client,
        threadId: options.threadId,
        field,
        container,
        updated: options.updated,
        revision: options.revision,
        edited: options.edited,
        emit: message => Queue.offerUnsafe(queue, message),
      })
    }),
  )

/**
 * Waits for a second person in the thread, then hands the field to the binder for as long as it is mounted. Never
 * succeeds: the composer is the page's for the thread's lifetime.
 */
export const bindWhenShared = <Message>(options: BindWhenSharedOptions<Message>) =>
  Effect.gen(function* () {
    const presenceOf = options.presenceOf ?? ((thread: string) => readPresence(options.client, thread))
    const company = yield* waitForCompany({ presenceOf, threadId: options.threadId, self: options.client.participant.id })
    const { bindSharedComposer } = yield* Effect.promise(() => import('./shared-composer.ts'))
    return yield* bindSharedComposer({
      client: options.client,
      threadId: options.threadId,
      field: options.field,
      container: options.container,
      updated: options.updated,
      revision: options.revision,
      edited: options.edited,
      emit: options.emit,
      session: options.session,
      company,
    })
  })
