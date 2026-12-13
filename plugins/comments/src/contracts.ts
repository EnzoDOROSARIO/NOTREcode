import { defineOperation } from '@notrecode/kernel/operation'
import { ParticipantRef } from '@notrecode/threads/contracts'
import { Schema } from 'effect'

/**
 * People's comments on a thread (multiplayer M7, decision D4): a discussion anchored on one message, replies under it,
 * Resolve and Reopen, `@name` mentions that reach the inbox. Comments live in this plugin's own table, never in the
 * thread's messages, so the agent's context (built from messages) never reads them: they are for the people sharing the
 * thread. v1 anchors messages only (D12); the anchor keeps a generic shape so tool calls and diff lines join later.
 * References: Linear's issue comments (threaded, Resolve), GitHub review conversations (Resolve conversation, the quoted
 * line on top), Figma comments (one popover per thread, reply field at its foot).
 */

/** Characters one comment keeps. */
const maxTextLength = 4_000
/** Characters of the anchored message a comment keeps as its excerpt. */
export const maxExcerptLength = 280
/** Comments one thread holds: past it, `comments.add` refuses. */
export const maxCommentsPerThread = 1_000

const ThreadId = Schema.NonEmptyString.annotate({ description: 'The thread the comments are on.' })
const CommentId = Schema.NonEmptyString.annotate({ description: 'The comment, as `comments.list` names it.' })
const Text = Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(maxTextLength)).annotate({
  description: 'What the person says; `@name` mentions a participant of the thread, who gets an inbox row. Surrounding whitespace is dropped.',
})

/** What a discussion hangs on. Only `message` in v1; the kind keeps room for tool calls and diff lines. */
const CommentAnchor = Schema.Struct({
  kind: Schema.Literals(['message']),
  id: Schema.String,
  /** The anchored message's words when the comment was made, cut to `maxExcerptLength`: shown on top of the discussion. */
  excerpt: Schema.String,
})

/** A participant with the name it had when it wrote (D23): a rename never rewrites who said what. */
export const CommentAuthor = Schema.Struct({ ...ParticipantRef.fields, name: Schema.NullOr(Schema.String) })
export type CommentAuthor = typeof CommentAuthor.Type

export const Comment = Schema.Struct({
  id: Schema.String,
  thread: Schema.String,
  anchor: CommentAnchor,
  /** The discussion's first comment this one replies to; null on that first comment. */
  parent: Schema.NullOr(Schema.String),
  author: CommentAuthor,
  text: Schema.String,
  /** Epoch milliseconds. */
  createdAt: Schema.Number,
  /** Set on a discussion's first comment while the discussion is resolved; always null on a reply. */
  resolvedAt: Schema.NullOr(Schema.Number),
  resolvedBy: Schema.NullOr(CommentAuthor),
})
export type Comment = typeof Comment.Type

/** A thread's comments, oldest first, and whether the caller may comment there (`threads.access`; unknown is yes). */
export const ThreadComments = Schema.Struct({ thread: Schema.String, comments: Schema.Array(Comment), canComment: Schema.Boolean })
export type ThreadComments = typeof ThreadComments.Type

export class CommentNotFound extends Schema.TaggedError<CommentNotFound>()('CommentNotFound', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The message a comment names is not in the thread (or the thread is not readable). */
export class CommentAnchorUnknown extends Schema.TaggedError<CommentAnchorUnknown>()('CommentAnchorUnknown', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class CommentLimit extends Schema.TaggedError<CommentLimit>()('CommentLimit', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class CommentStorageFailure extends Schema.TaggedError<CommentStorageFailure>()('CommentStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const commentsList = defineOperation({
  id: 'comments.list',
  kind: 'query',
  exposure: ['default', 'guest'],
  description:
    'The people’s comments on a thread, oldest first: each with the message it is on, its author, the discussion it replies to and whether that discussion is resolved. `message` narrows to the comments on one message. Comments are never part of the agent’s context. Read-only.',
  input: Schema.Struct({
    thread: ThreadId,
    message: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'Only the comments on this message.' })),
  }),
  output: ThreadComments,
  error: CommentStorageFailure,
})

export const commentsWatch = defineOperation({
  id: 'comments.watch',
  kind: 'subscription',
  exposure: ['default', 'guest'],
  description: 'The people’s comments on a thread, then all of them again after every change. Read-only.',
  input: Schema.Struct({ thread: ThreadId }),
  output: ThreadComments,
  error: CommentStorageFailure,
})

export const commentsAdd = defineOperation({
  id: 'comments.add',
  kind: 'mutation',
  exposure: ['default', 'guest'],
  description:
    'Comment on a message of a thread, for the people sharing it (the agent never reads comments): a new discussion on `message`, or a reply when `replyTo` names a comment of that discussion. `@name` mentions reach that person’s inbox. Runs only when the user asked. Returns the comment.',
  input: Schema.Struct({
    thread: ThreadId,
    message: Schema.NonEmptyString.annotate({ description: 'The message the comment is on, as `messages.list` names it.' }),
    text: Text,
    replyTo: Schema.optionalKey(CommentId.annotate({ description: 'A comment of the discussion to reply in; omit to start a discussion.' })),
  }),
  output: Comment,
  error: Schema.Union([CommentNotFound, CommentAnchorUnknown, CommentLimit, CommentStorageFailure]),
})

export const commentsResolve = defineOperation({
  id: 'comments.resolve',
  kind: 'mutation',
  exposure: ['default', 'guest'],
  description:
    'Resolve a discussion (`resolved: true`) or reopen it (`resolved: false`), named by any of its comments. Nothing is deleted: a resolved discussion stays readable and can be reopened. Runs only when the user asked. Returns the discussion’s first comment.',
  input: Schema.Struct({
    thread: ThreadId,
    comment: CommentId,
    resolved: Schema.Boolean.annotate({
      description: 'true resolves the discussion, so its comment shows as resolved; false reopens it.',
    }),
  }),
  output: Comment,
  error: Schema.Union([CommentNotFound, CommentStorageFailure]),
})

export const operations = [commentsList, commentsWatch, commentsAdd, commentsResolve] as const
