import { CurrentInvocation, Kernel } from '@maocode/kernel'
import { type MessagePart, type Quote, quotePartKind, threadsGet } from '@maocode/threads/contracts'
import { Clock, Effect, PubSub, Stream } from 'effect'
import {
  type Annotation,
  type AnnotationDrafts,
  type AnnotationEvent,
  AnnotationLimit,
  AnnotationNotFound,
  type annotationsAdd,
  AnnotationThreadUnknown,
  type annotationsRemove,
  type annotationsReveal,
  type annotationsUpdate,
  maxDrafts,
} from './contracts.ts'
import type { DraftOwner, DraftStore } from './store.ts'

/** One change a watcher of `owner` receives. */
export interface DraftChange {
  readonly owner: DraftOwner
  readonly event: AnnotationEvent
}

const sameOwner = (left: DraftOwner, right: DraftOwner) => left.thread === right.thread && left.participant === right.participant

/** The caller's drafts of `thread`: drafts are one person's, never shared with another participant of the thread. */
const ownerOf = (thread: string) => Effect.map(Effect.service(CurrentInvocation), invocation => ({ thread, participant: invocation.participant.id }))

const notFound = (id: string) =>
  new AnnotationNotFound({
    message: `no draft annotation ${id} on this thread`,
    hint: 'It was sent or deleted already; `mao annotations list <thread>` names the drafts that are left.',
  })

/**
 * The drafts as operations: every write answers the owner's drafts and tells the owner's watchers, so the composer's
 * chip, the list and the marks in the timeline of every tab follow one write.
 */
export const makeDrafts = (input: { readonly store: DraftStore; readonly changes: PubSub.PubSub<DraftChange> }) => {
  const { store, changes } = input

  const answer = (owner: DraftOwner) =>
    Effect.gen(function* () {
      const annotations = yield* store.list(owner)
      yield* PubSub.publish(changes, { owner, event: { _tag: 'Drafts', annotations } })
      return { threadId: owner.thread, annotations } satisfies AnnotationDrafts
    })

  const find = (owner: DraftOwner, id: string) =>
    Effect.flatMap(store.list(owner), annotations => {
      const found = annotations.find(annotation => annotation.id === id)
      return found === undefined ? Effect.fail(notFound(id)) : Effect.succeed(found)
    })

  const list = Effect.fn('annotations list')(function* (request: { readonly threadId: string }) {
    const owner = yield* ownerOf(request.threadId)
    return { threadId: owner.thread, annotations: yield* store.list(owner) } satisfies AnnotationDrafts
  })

  const add = Effect.fn('annotations add')(function* (request: typeof annotationsAdd.input.Type) {
    const owner = yield* ownerOf(request.threadId)
    const kernel = yield* Kernel
    yield* kernel.invoke(threadsGet, { thread: request.threadId }).pipe(
      Effect.mapError(
        () =>
          new AnnotationThreadUnknown({
            message: `no thread ${request.threadId} to annotate`,
            hint: 'Check the id: `mao threads list` prints the threads this installation holds.',
          }),
      ),
    )
    const drafts = yield* store.list(owner)
    if (drafts.length >= maxDrafts)
      return yield* new AnnotationLimit({
        message: `this thread already holds ${String(maxDrafts)} draft annotations`,
        hint: 'Send the message that carries them, or delete some with `mao annotations remove <thread> --id <id> --confirm`.',
      })
    // Strictly after the newest draft, so two added in one millisecond keep the order they were made in.
    const createdAt = Math.max(yield* Clock.currentTimeMillis, (drafts.at(-1)?.createdAt ?? 0) + 1)
    yield* store.insert({
      ...owner,
      id: crypto.randomUUID(),
      text: request.text.trim(),
      comment: (request.comment ?? '').trim(),
      messageId: request.messageId ?? '',
      createdAt,
    })
    return yield* answer(owner)
  })

  const update = Effect.fn('annotations update')(function* (request: typeof annotationsUpdate.input.Type) {
    const owner = yield* ownerOf(request.threadId)
    yield* find(owner, request.id)
    yield* store.updateComment(owner, { id: request.id, comment: request.comment.trim() })
    return yield* answer(owner)
  })

  const remove = Effect.fn('annotations remove')(function* (request: typeof annotationsRemove.input.Type) {
    const owner = yield* ownerOf(request.threadId)
    const ids = request.id === undefined ? (yield* store.list(owner)).map(annotation => annotation.id) : [(yield* find(owner, request.id)).id]
    yield* store.remove(owner, ids)
    return yield* answer(owner)
  })

  const reveal = Effect.fn('annotations reveal')(function* (request: typeof annotationsReveal.input.Type) {
    const owner = yield* ownerOf(request.threadId)
    const annotation = yield* find(owner, request.id)
    yield* PubSub.publish(changes, { owner, event: { _tag: 'Reveal', annotation, at: yield* Clock.currentTimeMillis } })
    return annotation
  })

  const watch = (request: { readonly threadId: string }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const owner = yield* ownerOf(request.threadId)
        const subscription = yield* PubSub.subscribe(changes)
        const first: AnnotationEvent = { _tag: 'Drafts', annotations: yield* store.list(owner) }
        return Stream.concat(
          Stream.make(first),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter(change => sameOwner(change.owner, owner)),
            Stream.map(change => change.event),
          ),
        )
      }),
    )

  /**
   * The parts a message the caller sends to `thread` gains: one quote per draft, in order. The drafts stay until the
   * message is written (`sent`), so a send that fails keeps them.
   */
  const quotesFor = Effect.fn('annotations attach')(function* (thread: string) {
    const owner = yield* ownerOf(thread)
    const annotations = yield* store.list(owner)
    return annotations.map((annotation): MessagePart => ({
      _tag: 'Extension',
      kind: quotePartKind,
      data: { text: annotation.text, comment: annotation.comment, messageId: annotation.messageId },
    }))
  })

  /**
   * The message was written with `delivered` quotes: the drafts they came from are delivered (each quote settles one
   * draft of the same passage and comment), and a draft added meanwhile stays for the next message.
   */
  const sent = Effect.fn('annotations sent')(function* (thread: string, delivered: ReadonlyArray<Quote>) {
    if (delivered.length === 0) return
    const owner = yield* ownerOf(thread)
    const left = [...delivered]
    const settled = (yield* store.list(owner)).filter((annotation: Annotation) => {
      const at = left.findIndex(quote => quote.text === annotation.text && quote.comment === annotation.comment && quote.messageId === annotation.messageId)
      if (at < 0) return false
      left.splice(at, 1)
      return true
    })
    yield* store.remove(
      owner,
      settled.map(annotation => annotation.id),
    )
    yield* answer(owner)
  })

  return { list, add, update, remove, reveal, watch, quotesFor, sent }
}
