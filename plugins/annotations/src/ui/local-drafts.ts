import { KernelClient } from '@notrecode/web-plugin/client'
import { DraftAnnotations, draftAnnotations, type DraftAnnotationsState, type NewLocalDraft } from '@notrecode/web-plugin/draft-annotations'
import { describeError } from '@notrecode/web-plugin/errors'
import { Cause, Duration, Effect, Predicate, Schema, Stream } from 'effect'
import { Annotation, AnnotationEvent, annotationsAdd, annotationsRemove, annotationsWatch } from '../contracts.ts'

/**
 * A thread's drafts as its views draw them: what the server lists, plus what was written on this page and is not listed
 * yet, minus what a message is taking (`draftAnnotations`). The timeline layer, the composer's chip and the panel read
 * the same list from here, so none of them shows a draft another one has let go.
 */

/** A draft as a view draws it. Without a `state` the server holds it. */
export const ShownAnnotation = Schema.Struct({
  ...Annotation.fields,
  state: Schema.optionalKey(Schema.Literals(['saving', 'failed'])),
  /** Why it was not saved, beside `state: 'failed'`. */
  error: Schema.optionalKey(Schema.String),
})
export type ShownAnnotation = typeof ShownAnnotation.Type

export const ShownEvent = Schema.Union([
  Schema.TaggedStruct('Drafts', { annotations: Schema.Array(ShownAnnotation) }),
  Schema.TaggedStruct('Reveal', { annotation: Annotation, at: Schema.Number }),
])
export type ShownEvent = typeof ShownEvent.Type

/** A view's own feed: the drafts, or why the server's could not be read (`refused`: asking again cannot help). */
export type DraftsFeed =
  | { readonly _tag: 'Event'; readonly event: ShownEvent }
  | { readonly _tag: 'Unread'; readonly message: string; readonly refused: boolean }

const shown = (threadId: string, listed: ReadonlyArray<Annotation>, state: DraftAnnotationsState): ReadonlyArray<ShownAnnotation> => {
  const visible = listed.filter(annotation => !DraftAnnotations.isTaken(state, annotation.id))
  const mine = state.local.filter(
    draft => draft.threadId === threadId && !state.taken.has(draft.key) && !listed.some(annotation => DraftAnnotations.same(annotation.id, draft.key)),
  )
  const last = listed.at(-1)?.index ?? 0
  return [
    ...visible,
    ...mine.map((draft, at): ShownAnnotation => ({
      id: DraftAnnotations.idOf(state, draft),
      index: last + at + 1,
      text: draft.text,
      comment: draft.comment,
      messageId: draft.messageId,
      path: '',
      startLine: 0,
      endLine: 0,
      side: 'new',
      revision: '',
      lineHash: '',
      createdAt: 0,
      ...(draft.state === 'saved' ? {} : { state: draft.state }),
      ...(draft.error === '' ? {} : { error: draft.error }),
    })),
  ]
}

/**
 * A policy refused this person the drafts (a viewer, a guest), or this server does not serve them. A connection at its
 * in-flight limit or a session being renewed is refused under the transport's other names, and passes.
 */
const refused = (error: unknown): boolean =>
  Predicate.isTagged(error, 'OperationDenied') && Predicate.hasProperty(error, 'by') && !String(error.by).startsWith('transport/')

const firstRetry = Duration.millis(500)
const lastRetry = Duration.seconds(15)

/** The server's drafts for as long as the view is up: a feed that failed is asked for again, slower each time. */
const served = (
  client: KernelClient['Service'],
  threadId: string,
  wait: Duration.Duration = firstRetry,
): Stream.Stream<AnnotationEvent | Extract<DraftsFeed, { readonly _tag: 'Unread' }>> =>
  Stream.suspend(() => {
    // An answer means the feed works again: the next failure starts from the short wait.
    let next = wait
    return client.stream(annotationsWatch, { threadId }).pipe(
      Stream.tap(() =>
        Effect.sync(() => {
          next = firstRetry
        }),
      ),
      Stream.catchCause(cause => {
        const error = Cause.squash(cause)
        const denied = refused(error)
        const unread = Stream.make({ _tag: 'Unread' as const, message: `The annotations could not be read (${describeError(error)}).`, refused: denied })
        if (denied) return unread
        const again = Stream.unwrap(
          Effect.as(
            Effect.sleep(next),
            Stream.suspend(() => served(client, threadId, Duration.min(Duration.times(next, 2), lastRetry))),
          ),
        )
        return Stream.concat(unread, again)
      }),
    )
  })

/** What the layer, the chip and the panel do with a thread's drafts. */
export class LocalDrafts {
  /** A thread's drafts as every view of this page shows them, then each change, the server's or this page's. */
  static readonly follow = (client: KernelClient['Service'], threadId: string, drafts: DraftAnnotations = draftAnnotations): Stream.Stream<DraftsFeed> =>
    Stream.suspend(() => {
      let listed: ReadonlyArray<Annotation> | null = null
      const draw = (state: DraftAnnotationsState): ReadonlyArray<DraftsFeed> => {
        const annotations = shown(threadId, listed ?? [], state)
        // Before the server's first answer, no drafts is not known yet: only one written here is worth showing.
        return listed === null && annotations.length === 0 ? [] : [{ _tag: 'Event', event: { _tag: 'Drafts', annotations } }]
      }
      const server = served(client, threadId).pipe(
        Stream.mapEffect((event): Effect.Effect<ReadonlyArray<DraftsFeed>> => {
          if (event._tag === 'Unread') return Effect.succeed([event])
          if (event._tag === 'Reveal') return Effect.succeed([{ _tag: 'Event', event }])
          listed = event.annotations
          return drafts
            .seen(
              threadId,
              event.annotations.map(annotation => annotation.id),
            )
            .pipe(Effect.map(() => draw(drafts.current())))
        }),
        Stream.flatMap(Stream.fromIterable),
      )
      return Stream.merge(server, drafts.changes.pipe(Stream.flatMap(state => Stream.fromIterable(draw(state)))))
    })

  /** Keeps a new draft on the page and saves it; its failure stays on it, with Retry. */
  static readonly save = (client: KernelClient['Service'], draft: NewLocalDraft, drafts: DraftAnnotations = draftAnnotations) =>
    drafts.save(
      draft,
      client.invoke(annotationsAdd, {
        threadId: draft.threadId,
        text: draft.text,
        comment: draft.comment,
        messageId: draft.messageId,
        idempotencyKey: draft.key,
      }),
    )

  /** Sends a draft that failed again, under its first key: a save whose answer was lost is not made twice. */
  static readonly retry = (client: KernelClient['Service'], id: string, drafts: DraftAnnotations = draftAnnotations) =>
    Effect.suspend(() => {
      const draft = drafts.current().local.find(entry => DraftAnnotations.same(entry.key, id) && entry.state === 'failed')
      return draft === undefined
        ? Effect.void
        : LocalDrafts.save(client, { key: draft.key, threadId: draft.threadId, text: draft.text, comment: draft.comment, messageId: draft.messageId }, drafts)
    })

  /** Deletes a draft: here when the server never got it, there otherwise. */
  static readonly remove = (client: KernelClient['Service'], threadId: string, id: string, drafts: DraftAnnotations = draftAnnotations) =>
    Effect.suspend((): Effect.Effect<void, unknown> => {
      const unsent = drafts.current().local.some(entry => DraftAnnotations.same(entry.key, id) && entry.state === 'failed')
      return Effect.andThen(
        drafts.discard(threadId, id),
        unsent ? Effect.void : Effect.asVoid(client.invoke(annotationsRemove, { threadId, id, confirm: true })),
      )
    })
}
