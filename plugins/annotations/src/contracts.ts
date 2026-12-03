import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * Annotations on a thread, ported from DSH's chat annotations (`@dshfiles/chat`, MIT: `AnnotateSelection.tsx`,
 * `annotate-selection.ts`, `annotation-anchors.ts`): a person selects a passage of the thread, writes what they think of
 * it, and the pair waits as a draft attachment of their next message. Sending that message carries every draft as a
 * quote part (`@maocode/threads` `quotePartKind`), which the timeline draws and the model reads; the drafts are cleared.
 *
 * Drafts belong to one person on one thread: two people annotating the same thread never see each other's drafts, and
 * an agent posting to the thread never carries a person's.
 */

/** Characters a quoted passage keeps; a longer selection is cut there. */
const maxQuoteLength = 4_000
/** Characters a comment keeps. */
const maxCommentLength = 4_000
/** Drafts one person keeps on one thread: past it, `annotations.add` refuses. */
export const maxDrafts = 50

const ThreadId = Schema.NonEmptyString.annotate({ description: 'The thread the annotation is on.' })
const AnnotationId = Schema.NonEmptyString.annotate({ description: 'The annotation, as `annotations.list` names it.' })
const QuoteText = Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(maxQuoteLength)).annotate({
  description: 'The quoted passage of the thread, as the person selected it; surrounding whitespace is dropped.',
})
const Comment = Schema.String.check(Schema.isMaxLength(maxCommentLength)).annotate({
  description: 'What the person says about the passage; empty for a bare quote.',
})
const MessageId = Schema.String.annotate({
  description: 'The message the passage was selected in, so a reader finds it again; empty when unknown.',
})

export const Annotation = Schema.Struct({
  id: Schema.String,
  /** 1 for the first draft of the thread: the number the list, the chip and the margin pin show. */
  index: Schema.Int,
  text: Schema.String,
  comment: Schema.String,
  messageId: Schema.String,
  /** Epoch milliseconds. */
  createdAt: Schema.Number,
})
export type Annotation = typeof Annotation.Type

/** A thread's drafts for the calling person, oldest first. */
export const AnnotationDrafts = Schema.Struct({ threadId: Schema.String, annotations: Schema.Array(Annotation) })
export type AnnotationDrafts = typeof AnnotationDrafts.Type

export class AnnotationNotFound extends Schema.TaggedError<AnnotationNotFound>()('AnnotationNotFound', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class AnnotationLimit extends Schema.TaggedError<AnnotationLimit>()('AnnotationLimit', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** `annotations.add` named a thread this installation does not hold. */
export class AnnotationThreadUnknown extends Schema.TaggedError<AnnotationThreadUnknown>()('AnnotationThreadUnknown', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class AnnotationStorageFailure extends Schema.TaggedError<AnnotationStorageFailure>()('AnnotationStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const annotationsList = defineOperation({
  id: 'annotations.list',
  kind: 'query',
  description:
    'The draft annotations the caller wrote on a thread, oldest first: each quoted passage, the comment and the message it was selected in. They ride with the caller’s next message to the thread. Read-only.',
  input: Schema.Struct({ threadId: ThreadId }),
  output: AnnotationDrafts,
  error: AnnotationStorageFailure,
})

export const annotationsAdd = defineOperation({
  id: 'annotations.add',
  kind: 'mutation',
  description:
    'Annotate a passage of a thread: the quoted text and a comment become a draft attachment of the caller’s next message there, which carries it to the agent as a quote. Runs only when the user asked. Returns the thread’s drafts.',
  input: Schema.Struct({
    threadId: ThreadId,
    text: QuoteText,
    comment: Schema.optionalKey(Comment),
    messageId: Schema.optionalKey(MessageId),
  }),
  output: AnnotationDrafts,
  error: Schema.Union([AnnotationLimit, AnnotationThreadUnknown, AnnotationStorageFailure]),
})

export const annotationsUpdate = defineOperation({
  id: 'annotations.update',
  kind: 'mutation',
  description: 'Change the comment of one draft annotation. Runs only when the user asked. Returns the thread’s drafts.',
  input: Schema.Struct({ threadId: ThreadId, id: AnnotationId, comment: Comment }),
  output: AnnotationDrafts,
  error: Schema.Union([AnnotationNotFound, AnnotationStorageFailure]),
})

export const annotationsRemove = defineOperation({
  id: 'annotations.remove',
  kind: 'mutation',
  description:
    'Delete draft annotations of a thread: the one `id` names, or every draft without one. Runs only when the user asked. Irreversible: `confirm: true` is required. Returns the thread’s drafts.',
  input: Schema.Struct({
    threadId: ThreadId,
    id: Schema.optionalKey(AnnotationId.annotate({ description: 'The annotation to delete; omit to delete every draft of the thread.' })),
    confirm: Schema.Literal(true).annotate({ description: 'Required: the drafts cannot be brought back.' }),
  }),
  output: AnnotationDrafts,
  error: Schema.Union([AnnotationNotFound, AnnotationStorageFailure]),
})

export const annotationsReveal = defineOperation({
  id: 'annotations.reveal',
  kind: 'mutation',
  description:
    'Show the passage a draft annotation quotes: every view of the thread the caller has open scrolls to it and highlights it for a moment. Changes nothing stored. Runs only when the user asked.',
  input: Schema.Struct({ threadId: ThreadId, id: AnnotationId }),
  output: Annotation,
  error: Schema.Union([AnnotationNotFound, AnnotationStorageFailure]),
})

/** What `annotations.watch` sends: the drafts after every change, and a passage to show (`annotations.reveal`). */
export const AnnotationEvent = Schema.Union([
  Schema.TaggedStruct('Drafts', { annotations: Schema.Array(Annotation) }),
  Schema.TaggedStruct('Reveal', { annotation: Annotation, at: Schema.Number }),
])
export type AnnotationEvent = typeof AnnotationEvent.Type

export const annotationsWatch = defineOperation({
  id: 'annotations.watch',
  kind: 'subscription',
  description:
    'The caller’s draft annotations of a thread, then the drafts again after each change, and each passage `annotations.reveal` asks to show. Read-only.',
  input: Schema.Struct({ threadId: ThreadId }),
  output: AnnotationEvent,
  error: AnnotationStorageFailure,
})

export const operations = [annotationsList, annotationsAdd, annotationsUpdate, annotationsRemove, annotationsReveal, annotationsWatch] as const
