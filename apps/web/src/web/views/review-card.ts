import { messagesWatch } from '@maocode/threads/contracts'
import {
  Review,
  reviewPartKind,
  reviewsAccept,
  reviewsComment,
  reviewsGet,
  reviewsList,
  reviewsReject,
  reviewsRequestChanges,
} from '@maocode/reviews/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Mount, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { scopedId } from '../id-scope.ts'
import { KernelClient } from '../kernel-client.ts'
import { makeKeptStreams } from '../kept-streams.ts'
import { Decision, Draft, reviewCardChannels, Side } from './review-card-facts.ts'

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

/** The layout's panel id: the card's facts travel on this tab's own channel (`review-card-facts.ts`). */
interface ReviewCardInputs {
  readonly panel: string
}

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

const failed = (error: unknown) => Effect.succeed(Message.Failed({ message: describeError(error) }))

const Load = Command.define('LoadReview', {
  args: { threadId: Schema.String },
  messages: [Message.Loaded, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) =>
    KernelClient.use(client =>
      Effect.flatMap(client.invoke(reviewsList, { threadId, limit: 1 }), ([newest]) =>
        newest === undefined ? Effect.succeed(null) : client.invoke(reviewsGet, { reviewId: newest.id }),
      ),
    ).pipe(
      Effect.map(review => Message.Loaded({ review })),
      Effect.catch(failed),
    ),
})

const AddComment = Command.define('AddReviewComment', {
  args: { reviewId: Schema.String, draft: Draft },
  messages: [Message.Commented, Message.Failed],
  execute: ({ reviewId, draft }: { readonly reviewId: string; readonly draft: typeof Draft.Type }) =>
    KernelClient.use(client =>
      Effect.andThen(
        client.invoke(reviewsComment, { reviewId, file: draft.file, line: draft.line, side: draft.side, body: draft.text }),
        client.invoke(reviewsGet, { reviewId }),
      ),
    ).pipe(
      Effect.map(review => Message.Commented({ review })),
      Effect.catch(failed),
    ),
})

const Decide = Command.define('DecideReview', {
  args: { reviewId: Schema.String, decision: Decision, text: Schema.String, correlationId: Schema.String },
  messages: [Message.Answered, Message.Failed],
  execute: ({
    reviewId,
    decision,
    text,
    correlationId,
  }: {
    readonly reviewId: string
    readonly decision: typeof Decision.Type
    readonly text: string
    readonly correlationId: string
  }) =>
    KernelClient.use(client => {
      const options = correlationId === '' ? undefined : { correlationId }
      if (decision === 'accept') return client.invoke(reviewsAccept, { reviewId }, options)
      if (decision === 'reject') return client.invoke(reviewsReject, { reviewId, ...(text.trim() === '' ? {} : { reason: text.trim() }) }, options)
      return client.invoke(reviewsRequestChanges, { reviewId, ...(text.trim() === '' ? {} : { text: text.trim() }) }, options)
    }).pipe(
      Effect.map(review => Message.Answered({ review })),
      Effect.catch(failed),
    ),
})

const isOpen = (review: Review | null) => review !== null && (review.status === 'pending' || review.status === 'reviewing')

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    SawCard: () => (model.threadId === '' ? { model } : { model, commands: [Load({ threadId: model.threadId })] }),
    Loaded: ({ review }) => ({ model: { ...model, review, error: '', draft: review?.id === model.review?.id ? model.draft : null } }),
    OpenedLine: ({ file, line, side }) => (isOpen(model.review) ? { model: { ...model, draft: { file, line, side, text: '' } } } : { model }),
    TypedComment: ({ text }) => ({ model: model.draft === null ? model : { ...model, draft: { ...model.draft, text } } }),
    CancelledComment: () => ({ model: { ...model, draft: null } }),
    SubmittedComment: () =>
      model.review === null || model.draft === null || model.draft.text.trim() === '' || model.busy
        ? { model }
        : { model: { ...model, busy: true }, commands: [AddComment({ reviewId: model.review.id, draft: model.draft })] },
    Commented: ({ review }) => ({ model: { ...model, review, draft: null, busy: false, error: '' } }),
    TypedChanges: ({ text }) => ({ model: { ...model, changes: text } }),
    Decided: ({ decision, correlationId }) =>
      model.review === null || model.busy
        ? { model }
        : {
            model: { ...model, busy: true },
            commands: [Decide({ reviewId: model.review.id, decision, text: model.changes, correlationId: correlationId ?? '' })],
          },
    Answered: ({ review }) => ({ model: { ...model, review, busy: false, changes: '', draft: null, error: '' } }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
  })

/**
 * The card, an Effect UI island (`review-card-component.ts`), loaded with this body. Its events are this card's own
 * messages; the review it draws comes down this tab's channel (`review-card-facts.ts`), published on every draw below.
 */
const ReviewCardIsland = Mount.defineStream('ReviewCardIsland', {
  args: { panel: Schema.String },
  messages: [Message.OpenedLine, Message.TypedComment, Message.CancelledComment, Message.SubmittedComment, Message.TypedChanges, Message.Decided],
  execute: input =>
    Stream.unwrap(
      Effect.promise(() => import('../effect-ui/island.ts')).pipe(
        Effect.map(bridge =>
          bridge.IslandBridge.run(
            {
              load: () => import('./review-card-component.ts').then(chunk => ({ component: chunk.ReviewCard, events: chunk.ReviewCardEvents })),
              toMessage: event => {
                switch (event._tag) {
                  case 'OpenedLine':
                    return Message.OpenedLine({ file: event.file, line: event.line, side: event.side })
                  case 'TypedComment':
                    return Message.TypedComment({ text: event.text })
                  case 'CancelledComment':
                    return Message.CancelledComment()
                  case 'SubmittedComment':
                    return Message.SubmittedComment()
                  case 'TypedChanges':
                    return Message.TypedChanges({ text: event.text })
                  case 'Decided':
                    return Message.Decided({ decision: event.decision })
                }
              },
            },
            { panel: input.panel },
            input.element,
          ),
        ),
      ),
    ),
})

const view = defineView<Model, Message, ReviewCardInputs>((model, inputs, h) => {
  reviewCardChannels.of(inputs.panel).publish({
    scope: scopedId('').replace(/^--/u, ''),
    review: model.review,
    draft: model.draft,
    changes: model.changes,
    busy: model.busy,
    error: model.error,
  })
  return h.keyed('div')(`review-card:${inputs.panel}`, [h.DataAttribute('review-card-island', ''), h.OnMount(ReviewCardIsland({ panel: inputs.panel }))], [])
})

/**
 * The review card: the thread's newest review (diff, commands, summary), line comments and the decision. The thread
 * panel keeps the review here, because the page's review commands and the ui-control snapshot read it; the card itself
 * is an Effect UI island that loads with the first review (`review-card-component.ts`).
 */
export const ReviewCard = Bundle.make('ReviewCard', { Model, Message, init: () => ({ model: reviewCardInitial('') }), update, subscriptions, view })

export const reviewCardInitial = (threadId: string): Model => ({ threadId, review: null, draft: null, changes: '', busy: false, error: '' })

/** Keeps the card when the thread did not change (a new run on the same thread). */
export const reviewCardFor = (model: Model, threadId: string): Model => (model.threadId === threadId ? model : reviewCardInitial(threadId))
