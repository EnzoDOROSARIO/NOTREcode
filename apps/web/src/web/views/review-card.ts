import { messagesWatch } from '@maocode/threads/contracts'
import { Review, reviewPartKind } from '@maocode/reviews/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { makeKeptStreams } from '../kept-streams.ts'
import { placeable } from './lazy-bundle.ts'

export const Side = Schema.Literals(['new', 'old'])
export const Draft = Schema.Struct({ file: Schema.String, line: Schema.Int, side: Side, text: Schema.String })

export const Model = Schema.Struct({
  threadId: Schema.String,
  /** The thread's newest review; null until one exists. */
  review: Schema.NullOr(Review),
  /** The line comment being written. */
  draft: Schema.NullOr(Draft),
  /** What to change, sent with a request for changes. */
  changes: Schema.String,
  /** A decision or comment is on its way: the actions wait for it. */
  busy: Schema.Boolean,
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Decision = Schema.Literals(['accept', 'changes', 'reject'])

export const Message = defineMessageUnion({
  SawCard: {},
  Loaded: { review: Schema.NullOr(Review) },
  OpenedLine: { file: Schema.String, line: Schema.Int, side: Side },
  TypedComment: { text: Schema.String },
  CancelledComment: {},
  SubmittedComment: {},
  Commented: { review: Review },
  TypedChanges: { text: Schema.String },
  /** `correlationId`: the WebMCP call that pressed the button (`webmcp:page.review.<verb>:<n>`), carried by the kernel call. */
  Decided: { decision: Decision, correlationId: Schema.optionalKey(Schema.String) },
  Answered: { review: Review },
  Failed: { message: Schema.String },
})
export type Message = typeof Message.Type

/** A review card message in the thread (in the snapshot or as it arrives) reloads the thread's newest review. */
/** This tab's stream outlives the tab collection's Subscription restarts (`kept-streams.ts`, plans/17 WB5). */
const liveStreams = makeKeptStreams<Message>({ grace: '5 seconds' })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    cards: entry(
      { threadId: Schema.String },
      {
        modelToDependencies: model => ({ threadId: model.threadId }),
        dependenciesToStream: ({ threadId }) =>
          threadId === ''
            ? Stream.empty
            : liveStreams.stream(
                `review:${threadId}`,
                Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId })))).pipe(
                  Stream.filter(event =>
                    (event._tag === 'Snapshot' ? event.messages : [event.message]).some(message =>
                      message.parts.some(part => part._tag === 'Extension' && part.kind === reviewPartKind),
                    ),
                  ),
                  Stream.map(() => Message.SawCard()),
                  Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
                ),
              ),
      },
    ),
  }))

/**
 * The review card: the thread's newest review (diff, commands, summary), line comments and the decision. The
 * subscription stays in the page; the card's update and view load with its first Message (`review-card-body.ts`), so
 * a page that never sees a review never downloads them.
 */
export const ReviewCard = placeable(
  Bundle.lazy(
    {
      name: 'ReviewCard',
      Model,
      Message,
      init: () => ({ model: reviewCardInitial('') }),
      subscriptions,
      while: defineView<Model, Message>((_model, h) => h.span([], [])),
    },
    () => import('./review-card-body.ts').then(chunk => chunk.body),
  ),
)

export const reviewCardInitial = (threadId: string): Model => ({ threadId, review: null, draft: null, changes: '', busy: false, error: '' })

/** Keeps the card when the thread did not change (a new run on the same thread). */
export const reviewCardFor = (model: Model, threadId: string): Model => (model.threadId === threadId ? model : reviewCardInitial(threadId))
