import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type MessagePart, messagesSend, type Quote, quotePartKind, threadsCreate, threadsGet } from '@notrecode/threads/contracts'
import { Clock, Effect, PubSub, Stream } from 'effect'
import {
  type Annotation,
  type AnnotationDrafts,
  type AnnotationEvent,
  AnnotationLimit,
  AnnotationNotFound,
  type annotationsAdd,
  AnnotationSendFailed,
  AnnotationThreadUnknown,
  type annotationsRemove,
  type annotationsReveal,
  type annotationsSend,
  type annotationsUpdate,
  maxDrafts,
} from './contracts.ts'
import type { DraftOwner, DraftStore } from './store.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/** One change a watcher of `owner` receives. */
export interface DraftChange {
  readonly owner: DraftOwner
  readonly event: AnnotationEvent
}

const sameOwner = (left: DraftOwner, right: DraftOwner) => left.thread === right.thread && left.participant === right.participant

/** A draft as the quote part a message carries: a file's path and lines only when it has them. */
const quoteOf = (annotation: Annotation): Quote => {
  if (annotation.path === '') return { text: annotation.text, comment: annotation.comment, messageId: annotation.messageId }
  const file = {
    text: annotation.text,
    comment: annotation.comment,
    messageId: annotation.messageId,
    path: annotation.path,
    startLine: annotation.startLine,
    endLine: annotation.endLine,
  }
  return annotation.side === 'old' ? { ...file, side: 'old' } : file
}

/** Whether a quote is the one `annotation` writes: the same passage, place and comment. */
const carries = (quote: Quote, annotation: Annotation) =>
  quote.text === annotation.text &&
  quote.comment === annotation.comment &&
  quote.messageId === annotation.messageId &&
  (quote.path ?? '') === annotation.path &&
  (quote.startLine ?? 0) === annotation.startLine

/** A new thread's title: the file the comments are on, or how many files. */
const titleFor = (drafts: ReadonlyArray<Annotation>) => {
  const files = [...new Set(drafts.map(draft => draft.path).filter(path => path !== ''))]
  if (files.length === 0) return 'Annotations'
  return files.length === 1 ? `Comments on ${files[0] ?? ''}` : `Comments on ${String(files.length)} files`
}

/** The caller's drafts of `thread`: drafts are one person's, never shared with another participant of the thread. */
const ownerOf = (thread: string) => Effect.map(Effect.service(CurrentInvocation), invocation => ({ thread, participant: invocation.participant.id }))

const notFound = (id: string) =>
  new AnnotationNotFound({
    message: `no draft annotation ${id} on this thread`,
    hint: 'It was sent or deleted already; `notre annotations list <thread>` names the drafts that are left.',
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
            hint: 'Check the id: `notre threads list` prints the threads this installation holds.',
          }),
      ),
    )
    const drafts = yield* store.list(owner)
    // A key names the draft it made: the same key again is the same request, answered without a second draft.
    const id = request.idempotencyKey === undefined ? WallClock.randomId() : `${owner.participant}:${request.idempotencyKey}`
    if (drafts.some(draft => draft.id === id)) return yield* answer(owner)
    if (drafts.length >= maxDrafts)
      return yield* new AnnotationLimit({
        message: `this thread already holds ${String(maxDrafts)} draft annotations`,
        hint: 'Send the message that carries them, or delete some with `notre annotations remove <thread> --id <id> --confirm`.',
      })
    // Strictly after the newest draft, so two added in one millisecond keep the order they were made in.
    const createdAt = Math.max(yield* Clock.currentTimeMillis, (drafts.at(-1)?.createdAt ?? 0) + 1)
    yield* store.insert({
      ...owner,
      id,
      text: request.text.trim(),
      comment: (request.comment ?? '').trim(),
      messageId: request.messageId ?? '',
      path: request.path ?? '',
      startLine: request.path === undefined ? 0 : (request.startLine ?? 1),
      endLine: request.path === undefined ? 0 : Math.max(request.startLine ?? 1, request.endLine ?? request.startLine ?? 1),
      side: request.path === undefined ? 'new' : (request.side ?? 'new'),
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
   * The parts a message the caller sends to `thread` gains: one quote per draft it does not carry already (a queued
   * message took its drafts with it), in order. The drafts stay until the message is written (`sent`), so a send that
   * fails keeps them.
   */
  const quotesFor = Effect.fn('annotations attach')(function* (thread: string, carried: ReadonlyArray<Quote> = []) {
    const owner = yield* ownerOf(thread)
    const left = [...carried]
    const annotations = (yield* store.list(owner)).filter(annotation => {
      const at = left.findIndex(quote => carries(quote, annotation))
      if (at < 0) return true
      left.splice(at, 1)
      return false
    })

    return annotations.map((annotation): MessagePart => ({ _tag: 'Extension', kind: quotePartKind, data: { ...quoteOf(annotation) } }))
  })

  /**
   * Quotes a message took with it come back as drafts: a queued message taken out of the queue (Remove, or Edit back
   * into the composer) gives its annotations back to the composer it took them from.
   */
  const restore = Effect.fn('annotations restore')(function* (thread: string, quotes: ReadonlyArray<Quote>) {
    if (quotes.length === 0) return
    const owner = yield* ownerOf(thread)
    let createdAt = Math.max(yield* Clock.currentTimeMillis, ((yield* store.list(owner)).at(-1)?.createdAt ?? 0) + 1)
    for (const quote of quotes)
      yield* store.insert({
        ...owner,
        id: WallClock.randomId(),
        text: quote.text,
        comment: quote.comment,
        messageId: quote.messageId,
        path: quote.path ?? '',
        startLine: quote.startLine ?? 0,
        endLine: quote.endLine ?? 0,
        side: quote.side ?? 'new',
        createdAt: createdAt++,
      })
    yield* answer(owner)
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
      const at = left.findIndex(quote => carries(quote, annotation))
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

  const unknownThread = (thread: string) =>
    new AnnotationThreadUnknown({
      message: `no thread ${thread} to send the annotations to`,
      hint: 'Check the id: `notre threads list` prints the threads this installation holds, or send with `--to new`.',
    })

  /**
   * One message carrying every draft: moved first to the thread it goes to (a new one in the same folder for `new`), then
   * posted there, where `messages.send`'s `prepare` attaches them as quotes; the agent's turn starts when its loop is
   * installed. A failed post leaves the drafts on the thread they moved to, where its composer shows them.
   */
  const send = Effect.fn('annotations send')(function* (request: typeof annotationsSend.input.Type) {
    const owner = yield* ownerOf(request.threadId)
    const drafts = yield* store.list(owner)
    if (drafts.length === 0)
      return yield* new AnnotationNotFound({
        message: 'no draft annotations on this thread to send',
        hint: 'Comment on lines in the Files panel or select a passage of the thread first; `notre annotations list <thread>` names the drafts.',
      })
    const kernel = yield* Kernel
    const source = yield* kernel.invoke(threadsGet, { thread: request.threadId }).pipe(Effect.mapError(() => unknownThread(request.threadId)))
    const to = request.to ?? source.id
    const target =
      to === 'new'
        ? yield* kernel
            .invoke(threadsCreate, source.project === null ? { title: titleFor(drafts) } : { title: titleFor(drafts), project: source.project })
            .pipe(
              Effect.mapError(
                error =>
                  new AnnotationSendFailed({ message: `the new thread could not be created: ${error.message}`, hint: 'Retry, or send to an existing thread.' }),
              ),
            )
        : yield* kernel.invoke(threadsGet, { thread: to }).pipe(Effect.mapError(() => unknownThread(to)))
    if (target.id !== source.id) {
      yield* store.move(owner, target.id)
      yield* answer(owner)
    }
    const message = yield* kernel
      .invoke(messagesSend, {
        thread: target.id,
        parts: request.text === undefined || request.text.trim() === '' ? [] : [{ _tag: 'Text', text: request.text.trim() }],
      })
      .pipe(
        Effect.mapError(
          error =>
            new AnnotationSendFailed({
              message: `the annotations could not be sent: ${error.message}`,
              hint: 'They wait as drafts on the thread they were sent to; send that thread’s next message to deliver them.',
            }),
        ),
      )
    // The composer's Send is a post plus a turn; without an agent loop the message waits for whoever runs one.
    yield* kernel.invokeEncoded('agent.run', { threadId: target.id }).pipe(Effect.ignore)

    return { threadId: target.id, messageId: message.id }
  })

  return { list, add, update, remove, reveal, send, watch, quotesFor, sent, restore }
}
