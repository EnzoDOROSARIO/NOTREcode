import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import type { Html } from '@effect/ui/html'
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
import { Effect, Layer, Schema, Stream } from 'effect'
import { explainError } from '../../errors.ts'
import { scopedId } from '../../id-scope.ts'
import { KernelClient } from '../../kernel-client.ts'
import { makeKeptStreams } from '../../kept-streams.ts'
import type { ReviewCardEvents } from '../../views/review-card-component.ts'
import { Decision, Draft, reviewCardChannels, Side } from '../../views/review-card-facts.ts'

/** Loaded with the first panel that draws it, as the islands were: the page's entry carries none of them. */
const ReviewCard = Component.lazy('ReviewCard', () => import('../../views/review-card-component.ts').then(module => module.ReviewCard))

/**
 * The review card as a part of the Effect UI shell (`plans/work/effect-ui-phase4.md` §6): the thread's newest review,
 * the line comment draft, the changes text and the decision. The page's review commands and the ui-control snapshot
 * read this Model; the card itself is `review-card-component.ts`.
 */
export const ReviewCardModel = Schema.Struct({
  threadId: Schema.String,
  /** The thread's newest review; null until one exists. */
  review: Schema.NullOr(Review),
  /** The line comment being written. */
  draft: Schema.NullOr(Draft),
  /** What to change, sent with a request for changes. */
  changes: Schema.String,
  /** A decision or comment is on its way: the actions wait for it. */
  busy: Schema.Boolean,
  /** What a failed decision or comment said, in the page's words (`explainError`). */
  error: Schema.String,
  /** The wire tag behind `error`, drawn as `data-error-tag`; empty when nothing failed. */
  errorTag: Schema.String,
})
export type ReviewCardModel = typeof ReviewCardModel.Type

export const ReviewCardMessage = UiSchema.TaggedEnum({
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
  Failed: { message: Schema.String, tag: Schema.String },
})
export type ReviewCardMessage = typeof ReviewCardMessage.Type

/** The card draws the words and carries the wire tag as data (`errors.ts`): the tag is not part of the sentence. */
const explained = (error: unknown): ReviewCardMessage => {
  const said = explainError(error)
  return ReviewCardMessage.Failed({ message: said.text, tag: said.tag })
}

const failed = (error: unknown) => Effect.succeed(explained(error))

class LoadReview extends Command.Service<LoadReview>()('LoadReview', { args: { threadId: Schema.String }, success: ReviewCardMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId }) =>
        Effect.flatMap(client.invoke(reviewsList, { threadId, limit: 1 }), ([newest]) =>
          newest === undefined ? Effect.succeed(null) : client.invoke(reviewsGet, { reviewId: newest.id }),
        ).pipe(
          Effect.map(review => ReviewCardMessage.Loaded({ review })),
          Effect.catch(failed),
        )
    }),
  )
}

class AddReviewComment extends Command.Service<AddReviewComment>()('AddReviewComment', {
  args: { reviewId: Schema.String, draft: Draft },
  success: ReviewCardMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ reviewId, draft }) =>
        Effect.andThen(
          client.invoke(reviewsComment, { reviewId, file: draft.file, line: draft.line, side: draft.side, body: draft.text }),
          client.invoke(reviewsGet, { reviewId }),
        ).pipe(
          Effect.map(review => ReviewCardMessage.Commented({ review })),
          Effect.catch(failed),
        )
    }),
  )
}

class DecideReview extends Command.Service<DecideReview>()('DecideReview', {
  args: { reviewId: Schema.String, decision: Decision, text: Schema.String, correlationId: Schema.String },
  success: ReviewCardMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ reviewId, decision, text, correlationId }) => {
        const options = correlationId === '' ? undefined : { correlationId }
        const said = text.trim()
        const decided =
          decision === 'accept'
            ? client.invoke(reviewsAccept, { reviewId }, options)
            : decision === 'reject'
              ? client.invoke(reviewsReject, said === '' ? { reviewId } : { reviewId, reason: said }, options)
              : client.invoke(reviewsRequestChanges, said === '' ? { reviewId } : { reviewId, text: said }, options)
        return decided.pipe(
          Effect.map(review => ReviewCardMessage.Answered({ review })),
          Effect.catch(failed),
        )
      }
    }),
  )
}

/** What the review card's Commands need: the page's connection. */
const layer = Layer.mergeAll(LoadReview.layer, AddReviewComment.layer, DecideReview.layer)

type ReviewCardCommand = Command.Command<ReviewCardMessage, LoadReview | AddReviewComment | DecideReview>

interface ReviewCardStep {
  readonly model: ReviewCardModel
  readonly commands: ReadonlyArray<ReviewCardCommand>
}

const init = (threadId: string): ReviewCardModel => ({
  threadId,
  review: null,
  draft: null,
  changes: '',
  busy: false,
  error: '',
  errorTag: '',
})

/** Keeps the card when the thread did not change (a new run on the same thread). */
const forThread = (model: ReviewCardModel, threadId: string): ReviewCardModel => (model.threadId === threadId ? model : init(threadId))

const isOpen = (review: Review | null) => review !== null && (review.status === 'pending' || review.status === 'reviewing')

const only = (model: ReviewCardModel): ReviewCardStep => ({ model, commands: [] })

const update = (model: ReviewCardModel, message: ReviewCardMessage): ReviewCardStep => {
  switch (message._tag) {
    case 'SawCard':
      return model.threadId === '' ? only(model) : { model, commands: [LoadReview.make({ threadId: model.threadId })] }
    case 'Loaded':
      return only({ ...model, review: message.review, error: '', errorTag: '', draft: message.review?.id === model.review?.id ? model.draft : null })
    case 'OpenedLine':
      return isOpen(model.review) ? only({ ...model, draft: { file: message.file, line: message.line, side: message.side, text: '' } }) : only(model)
    case 'TypedComment':
      return only(model.draft === null ? model : { ...model, draft: { ...model.draft, text: message.text } })
    case 'CancelledComment':
      return only({ ...model, draft: null })
    case 'SubmittedComment':
      return model.review === null || model.draft === null || model.draft.text.trim() === '' || model.busy
        ? only(model)
        : { model: { ...model, busy: true }, commands: [AddReviewComment.make({ reviewId: model.review.id, draft: model.draft })] }
    case 'Commented':
      return only({ ...model, review: message.review, draft: null, busy: false, error: '', errorTag: '' })
    case 'TypedChanges':
      return only({ ...model, changes: message.text })
    case 'Decided':
      return model.review === null || model.busy
        ? only(model)
        : {
            model: { ...model, busy: true },
            commands: [
              DecideReview.make({ reviewId: model.review.id, decision: message.decision, text: model.changes, correlationId: message.correlationId ?? '' }),
            ],
          }
    case 'Answered':
      return only({ ...model, review: message.review, busy: false, changes: '', draft: null, error: '', errorTag: '' })
    case 'Failed':
      return only({ ...model, busy: false, error: message.message, errorTag: message.tag })
  }
}

/** This tab's stream outlives the shell's Subscription restarts (`kept-streams.ts`, plans/17 WB5). */
const liveStreams = makeKeptStreams<ReviewCardMessage>({ grace: '5 seconds' })

/** A review card message in the thread (in the snapshot or as it arrives) reloads the thread's newest review. */
const watchCards = (threadId: string): Stream.Stream<ReviewCardMessage, never, KernelClient> =>
  liveStreams.stream(
    `review:${threadId}`,
    Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId })))).pipe(
      Stream.filter(event =>
        (event._tag === 'Snapshot' ? event.messages : [event.message]).some(message =>
          message.parts.some(part => part._tag === 'Extension' && part.kind === reviewPartKind),
        ),
      ),
      Stream.map(() => ReviewCardMessage.SawCard()),
      Stream.catch(error => Stream.make(explained(error))),
    ),
  )

/** `prefix` keeps two panels' keys apart in one shell instance (a key may appear once per instance). */
const subscriptions = <M>(
  model: ReviewCardModel,
  wrap: (message: ReviewCardMessage) => M,
  prefix = '',
): ReadonlyArray<Subscription.Subscription<M, KernelClient>> =>
  model.threadId === '' ? [] : [Subscription.make(`${prefix}cards`, model.threadId, threadId => watchCards(threadId).pipe(Stream.map(wrap)))]

interface ReviewCardInputs<M> {
  /** The layout's panel id: the card's facts travel on this tab's own channel (`review-card-facts.ts`). */
  readonly panel: string
  readonly wrap: (message: ReviewCardMessage) => M
}

const fromEvent = (event: typeof ReviewCardEvents.Type): ReviewCardMessage => {
  switch (event._tag) {
    case 'OpenedLine':
      return ReviewCardMessage.OpenedLine({ file: event.file, line: event.line, side: event.side })
    case 'TypedComment':
      return ReviewCardMessage.TypedComment({ text: event.text })
    case 'CancelledComment':
      return ReviewCardMessage.CancelledComment()
    case 'SubmittedComment':
      return ReviewCardMessage.SubmittedComment()
    case 'TypedChanges':
      return ReviewCardMessage.TypedChanges({ text: event.text })
    case 'Decided':
      return ReviewCardMessage.Decided({ decision: event.decision })
  }
}

/** The card's host: this draw's review, published on the tab's channel the card reads. */
const view = <M>(h: Html.H<M>, model: ReviewCardModel, inputs: ReviewCardInputs<M>) => {
  reviewCardChannels.of(inputs.panel).publish({
    scope: scopedId('').replace(/^--/u, ''),
    review: model.review,
    draft: model.draft,
    changes: model.changes,
    busy: model.busy,
    error: model.error,
  })
  return h.div
    .key(`review-card:${inputs.panel}`)
    .attr('data-review-card-island', '')
    .attr('data-error-tag', model.errorTag)
    .children(ReviewCard(h, { key: `review-card:${inputs.panel}`, props: { panel: inputs.panel }, onEmit: event => inputs.wrap(fromEvent(event)) }))
}

/** The review card part: what the shell root calls for each thread panel. */
export class ReviewCardPart {
  static readonly layer = layer
  static readonly init = init
  /** Keeps the card when the thread did not change (a new run on the same thread). */
  static readonly forThread = forThread
  static readonly update = update
  static readonly subscriptions = subscriptions
  static readonly view = view
}
