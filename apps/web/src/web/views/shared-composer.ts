import { draftsOpen } from '@maocode/drafts/contracts'
import type { TransportClient } from '@maocode/transport/client'
import { Deferred, Effect, Queue, Schema, Stream } from 'effect'
import { Mount } from 'foldkit'
import type { CallableTaggedStruct } from 'foldkit/schema'
import { pageClient } from '../kernel-client.ts'
import { shouldShare, type CursorWatcher } from './composer-cursors.ts'
import { bindDraft, newCursorSession } from './draft-sync.ts'

/**
 * The thread composer, shared (plan invite-collab C7, lead decisions 1 and 3): while one person is in the thread the
 * field is the page's own uncontrolled composer and no draft exists. Once `presence.list` shows a second person, the
 * field binds to the thread's one composer draft: text travels through the drafts CRDT (draft-sync.ts, its own chunk and
 * Yjs), each person's caret is drawn named, and whoever presses Send sends as themselves; the cleared field is a draft
 * edit, so it clears for everyone.
 *
 * Everything stays local when the server cannot share (no presence, no drafts plugin, `composer: 'off'`): a composer
 * that cannot sync must still type.
 */

/** The presence answer this module reads, decoded here because the presence package is the plugin's, not the web app's. */
export interface SharedPresence {
  readonly heartbeatMillis: number
  readonly watchers: ReadonlyArray<CursorWatcher>
}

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

/** The transport surface the shared composer needs; a test binds a kernel through the same shape. */
export type SharedComposerClient = Pick<TransportClient, 'participant' | 'invoke' | 'stream' | 'invokeById'>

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

export interface BindSharedComposerOptions<Message> {
  readonly client: SharedComposerClient
  readonly threadId: string
  readonly field: HTMLTextAreaElement
  /** The shell's caret container; found next to the field when omitted. */
  readonly container?: HTMLElement | null
  /** The page message that records the field's text (`Message.UpdatedDraft`). */
  readonly updated: (value: { readonly value: string }) => Message
  readonly emit: (message: Message) => void
  /** Test seam and integration point; defaults to `presence.list` on the client. */
  readonly presenceOf?: (thread: string) => Effect.Effect<SharedPresence, unknown>
  readonly session?: string
}

/**
 * The shared composer for one field, until the field leaves the page: poll presence, open the thread's composer draft,
 * seed it with what was typed before the second person arrived, then follow it. Never succeeds: it is the page's
 * composer for as long as it is mounted.
 */
export const bindSharedComposer = <Message>(options: BindSharedComposerOptions<Message>) =>
  Effect.gen(function* () {
    const presenceOf = options.presenceOf ?? ((thread: string) => readPresence(options.client, thread))
    const company = yield* waitForCompany({ presenceOf, threadId: options.threadId, self: options.client.participant.id })
    const opened = yield* options.client.invoke(draftsOpen, { thread: options.threadId, purpose: 'composer' }).pipe(
      // A server without drafts, or one whose composer is switched off, keeps the field local: typing never waits on it.
      Effect.catch(() => Effect.succeed(undefined)),
    )
    if (opened === undefined) return yield* Effect.never

    const names = new Map(company.watchers.flatMap(watcher => (watcher.name === null ? [] : [[watcher.participant, watcher.name] as const])))
    // The caret layer loads with the sync chunk, on the first shared thread: a lone user never downloads it.
    const { mountCursorOverlay } = yield* Effect.promise(() => import('./cursor-overlay.ts'))
    const overlay = yield* Effect.acquireRelease(
      Effect.sync(() =>
        mountCursorOverlay({
          field: options.field,
          container: options.container ?? options.field.closest('form')?.querySelector<HTMLElement>('[data-part="composer-cursors"]') ?? null,
          invokeById: options.client.invokeById,
          nameOf: participant => names.get(participant),
        }),
      ),
      overlay => Effect.sync(() => overlay.destroy()),
    )

    return yield* bindDraft({
      client: options.client,
      draftId: opened.draft.id,
      field: options.field,
      titleField: null,
      // The composer has no status line of its own: saving, failure and removal change nothing it draws.
      emit: () => undefined,
      onText: value => options.emit(options.updated({ value })),
      seed: () => options.field.value,
      // The page knows the field is shared only once the draft's snapshot is in it, so nothing types into a void.
      onBound: () => {
        options.field.dataset.shared = 'on'
      },
      cursors: { session: options.session ?? newCursorSession(), render: overlay.render },
      submitForm: options.field.closest('form'),
      // Enter sends without submitting the form (the textarea's keydown handler), so the clear is also reconciled.
      reconcileMillis: 250,
    })
  })

/**
 * The Mount the thread view puts on its textarea (lead hunk H1): `sharedComposer({ updated: Message.UpdatedDraft })` at
 * module scope, `OnMount` on the textarea with `{ threadId }`. It dispatches through the page's own message union, so the
 * composer text stays in the Model and Send reads it like any other message.
 */
export const sharedComposer = (options: { readonly updated: CallableTaggedStruct<'UpdatedDraft', { readonly value: Schema.String }> }) =>
  Mount.defineStream('SharedComposer', {
    args: { threadId: Schema.String },
    messages: [options.updated],
    execute: ({ element, threadId }) =>
      Stream.callback<ReturnType<typeof options.updated>>(queue =>
        Effect.gen(function* () {
          const client = yield* Deferred.await(pageClient)
          // H1 mounts this on the composer's textarea; any other element leaves the field to the page.
          if (!(element instanceof HTMLTextAreaElement)) return yield* Effect.never
          return yield* bindSharedComposer({
            client,
            threadId,
            field: element,
            updated: options.updated,
            emit: message => Queue.offerUnsafe(queue, message),
          })
        }),
      ),
  })
