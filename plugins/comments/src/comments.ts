import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type Message, messagesList } from '@notrecode/threads/contracts'
import { Clock, Effect, Option, PubSub, Schema, Stream } from 'effect'
import {
  type Comment,
  CommentAnchorUnknown,
  type CommentAuthor,
  CommentLimit,
  CommentNotFound,
  type commentsAdd,
  type commentsList,
  type commentsResolve,
  type ThreadComments,
  maxCommentsPerThread,
  maxExcerptLength,
} from './contracts.ts'
import type { CommentStore } from './store.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/** Messages read back, newest first, to find the one a comment is on: comments land on recent messages. */
const anchorPages = 10
const anchorPageSize = 500

const ResolvedNames = Schema.Struct({ profiles: Schema.Array(Schema.Struct({ participant: Schema.String, name: Schema.String })) })
const Access = Schema.Struct({ rights: Schema.Array(Schema.String) })

const notFound = (id: string) =>
  new CommentNotFound({
    message: `no comment ${id} on this thread`,
    hint: '`notre comments list <thread>` names the comments of the thread.',
  })

const anchorUnknown = (thread: string, message: string) =>
  new CommentAnchorUnknown({
    message: `no message ${message} in thread ${thread}`,
    hint: 'Comment on a message the thread holds: `notre threads messages <thread>` lists them with their ids.',
  })

/** The words of a message a discussion shows on top: its text, on one line, cut to the excerpt's length. */
const excerptOf = (message: Message): string => {
  const text = message.parts
    .flatMap(part => (part._tag === 'Text' ? [part.text] : []))
    .join(' ')
    .replaceAll(/\s+/gu, ' ')
    .trim()
  return text.length <= maxExcerptLength ? text : `${text.slice(0, maxExcerptLength - 1).trimEnd()}…`
}

/**
 * The comments as operations: every write tells the thread's watchers, so each open message of every page follows one
 * write. Reads and writes run as the caller: the anchored message is read through `messages.list`, so a caller who
 * cannot read the thread cannot comment on it even without the members plugin's guard.
 */
export const makeComments = (input: { readonly store: CommentStore; readonly changes: PubSub.PubSub<string> }) => {
  const { store, changes } = input

  /** The caller, with the name `participants.resolve` gives it now (a snapshot, D23); no name when nothing answers. */
  const caller = Effect.gen(function* () {
    const invocation = yield* CurrentInvocation
    const kernel = yield* Kernel
    const participant = invocation.participant
    const name = yield* kernel.invokeEncoded('participants.resolve', { ids: [participant.id] }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(ResolvedNames)),
      Effect.map(answer => answer.profiles.find(profile => profile.participant === participant.id)?.name ?? null),
      Effect.orElseSucceed(() => null),
    )

    return { id: participant.id, kind: participant.kind, installation: participant.installation ?? null, name } satisfies CommentAuthor
  })

  /** Whether the caller holds `comment` on the thread: unknown rights (no members plugin) refuse nothing. */
  const canComment = (thread: string) =>
    Effect.flatMap(Kernel, kernel =>
      kernel.invokeEncoded('threads.access', { thread }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Access)),
        Effect.map(access => access.rights.includes('comment')),
        Effect.orElseSucceed(() => true),
      ),
    )

  const snapshot = (thread: string, may: boolean) =>
    Effect.map(store.list(thread), comments => ({ thread, comments, canComment: may }) satisfies ThreadComments)

  /** The message a comment is on, read as the caller; a missing message or an unreadable thread is the same refusal. */
  const anchored = Effect.fn('comments anchor')(function* (thread: string, message: string) {
    const kernel = yield* Kernel
    let cursor: number | undefined
    // Pages follow each other: the next one starts at the cursor the previous one answered.
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
    for (let page = 0; page < anchorPages; page++) {
      const request: typeof messagesList.input.Type =
        cursor === undefined ? { thread, order: 'desc', limit: anchorPageSize } : { thread, order: 'desc', limit: anchorPageSize, cursor }
      const answer = yield* kernel.invoke(messagesList, request).pipe(Effect.mapError(() => anchorUnknown(thread, message)))
      const found = answer.messages.find(entry => entry.id === message)
      if (found !== undefined) return found
      if (answer.next === null) break
      cursor = answer.next
    }
    return yield* anchorUnknown(thread, message)
  })

  const list = Effect.fn('comments list')(function* (request: typeof commentsList.input.Type) {
    const answer = yield* snapshot(request.thread, yield* canComment(request.thread))

    return request.message === undefined ? answer : { ...answer, comments: answer.comments.filter(comment => comment.anchor.id === request.message) }
  })

  const add = Effect.fn('comments add')(function* (request: typeof commentsAdd.input.Type) {
    const existing = yield* store.list(request.thread)
    if (existing.length >= maxCommentsPerThread)
      return yield* new CommentLimit({
        message: `this thread already holds ${String(maxCommentsPerThread)} comments`,
        hint: 'Resolve the discussions that are done and continue in a new thread, or fork this one (`notre threads fork <thread>`).',
      })
    const message = yield* anchored(request.thread, request.message)
    const parent = request.replyTo === undefined ? null : existing.find(comment => comment.id === request.replyTo)
    if (parent === undefined) return yield* notFound(request.replyTo ?? '')
    // A reply joins its discussion's first comment, on that comment's message: discussions are one level deep (Linear).
    const root = parent === null ? null : (existing.find(comment => comment.id === parent.parent) ?? parent)
    if (root !== null && root.anchor.id !== message.id) return yield* notFound(request.replyTo ?? '')
    const comment: Comment = {
      id: WallClock.randomId(),
      thread: request.thread,
      anchor: root?.anchor ?? { kind: 'message', id: message.id, excerpt: excerptOf(message) },
      parent: root?.id ?? null,
      author: yield* caller,
      text: request.text.trim(),
      // Strictly after the newest comment, so two added in one millisecond keep the order they were made in.
      createdAt: Math.max(yield* Clock.currentTimeMillis, (existing.at(-1)?.createdAt ?? 0) + 1),
      resolvedAt: null,
      resolvedBy: null,
    }
    yield* store.insert(comment)
    yield* PubSub.publish(changes, request.thread)

    return comment
  })

  const resolve = Effect.fn('comments resolve')(function* (request: typeof commentsResolve.input.Type) {
    const existing = yield* store.list(request.thread)
    const named = existing.find(comment => comment.id === request.comment)
    if (named === undefined) return yield* notFound(request.comment)
    const rootId = named.parent ?? named.id
    const resolved = request.resolved ? { at: yield* Clock.currentTimeMillis, by: yield* caller } : null
    yield* store.resolve({ thread: request.thread, id: rootId, resolved })
    yield* PubSub.publish(changes, request.thread)
    const after = Option.fromNullishOr((yield* store.list(request.thread)).find(comment => comment.id === rootId))
    return yield* Option.match(after, { onNone: () => Effect.fail(notFound(rootId)), onSome: Effect.succeed })
  })

  const watch = (request: { readonly thread: string }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes)
        const may = yield* canComment(request.thread)
        const first = yield* snapshot(request.thread, may)

        return Stream.concat(
          Stream.make(first),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter(thread => thread === request.thread),
            Stream.mapEffect(() => snapshot(request.thread, may)),
          ),
        )
      }),
    )

  return { list, add, resolve, watch }
}
