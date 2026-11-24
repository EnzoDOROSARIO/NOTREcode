import { messagesWatch } from '@maocode/threads/contracts'
import {
  type DiffFile,
  type DiffLine,
  Review,
  type ReviewComment,
  reviewPartKind,
  reviewsAccept,
  reviewsComment,
  reviewsGet,
  reviewsList,
  reviewsReject,
  reviewsRequestChanges,
} from '@maocode/reviews/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button, Recipes } from 'foldkit-mixins-ui'
import { classes, inlineError, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'

const Side = Schema.Literals(['new', 'old'])
const Draft = Schema.Struct({ file: Schema.String, line: Schema.Int, side: Side, text: Schema.String })

const Model = Schema.Struct({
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
type Model = typeof Model.Type

const Decision = Schema.Literals(['accept', 'changes', 'reject'])

const Message = defineMessageUnion({
  SawCard: {},
  Loaded: { review: Schema.NullOr(Review) },
  OpenedLine: { file: Schema.String, line: Schema.Int, side: Side },
  TypedComment: { text: Schema.String },
  CancelledComment: {},
  SubmittedComment: {},
  Commented: { review: Review },
  TypedChanges: { text: Schema.String },
  Decided: { decision: Decision },
  Answered: { review: Review },
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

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
  args: { reviewId: Schema.String, decision: Decision, text: Schema.String },
  messages: [Message.Answered, Message.Failed],
  execute: ({ reviewId, decision, text }: { readonly reviewId: string; readonly decision: typeof Decision.Type; readonly text: string }) =>
    KernelClient.use(client => {
      if (decision === 'accept') return client.invoke(reviewsAccept, { reviewId })
      if (decision === 'reject') return client.invoke(reviewsReject, { reviewId, ...(text.trim() === '' ? {} : { reason: text.trim() }) })
      return client.invoke(reviewsRequestChanges, { reviewId, ...(text.trim() === '' ? {} : { text: text.trim() }) })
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
    Decided: ({ decision }) =>
      model.review === null || model.busy
        ? { model }
        : { model: { ...model, busy: true }, commands: [Decide({ reviewId: model.review.id, decision, text: model.changes })] },
    Answered: ({ review }) => ({ model: { ...model, review, busy: false, changes: '', draft: null, error: '' } }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
  })

/** A review card message in the thread (in the snapshot or as it arrives) reloads the thread's newest review. */
const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    cards: entry(
      { threadId: Schema.String },
      {
        modelToDependencies: model => ({ threadId: model.threadId }),
        dependenciesToStream: ({ threadId }) =>
          threadId === ''
            ? Stream.empty
            : Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId })))).pipe(
                Stream.filter(event =>
                  (event._tag === 'Snapshot' ? event.messages : [event.message]).some(message =>
                    message.parts.some(part => part._tag === 'Extension' && part.kind === reviewPartKind),
                  ),
                ),
                Stream.map(() => Message.SawCard()),
                Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
              ),
      },
    ),
  }))

const AcceptStyle = Recipes.Button.style({ size: 'sm' })
const SecondaryStyle = Recipes.Button.style({ variant: 'outline', tone: 'neutral', size: 'sm' })
const LineStyle = Recipes.Button.style({ variant: 'ghost', tone: 'neutral', size: 'xs' })

const styles = {
  card: css.class({
    display: 'grid',
    gap: 1.5,
    marginTop: 1.5,
    paddingBlock: 1.75,
    paddingInline: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
    minWidth: 0,
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }),
  title: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium' }),
  status: css.class({ fontSize: 'xs', color: 'fg-muted', fontFamily: 'mono' }),
  stats: css.class({ marginLeft: 'auto', fontSize: 'sm', color: 'fg-muted' }),
  summary: css.class({ margin: 0, overflowWrap: 'anywhere' }),
  commands: css.class({ display: 'grid', gap: 0.5, margin: 0, paddingLeft: 0, listStyle: 'none', fontSize: 'sm' }),
  command: css.class({ display: 'flex', gap: 1, alignItems: 'baseline', minWidth: 0 }),
  commandText: css.class({ fontFamily: 'mono', overflowWrap: 'anywhere' }),
  badge: css.class({ fontSize: 'xs', color: 'fg-muted', whiteSpace: 'nowrap' }),
  file: css.class({ borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'md', overflow: 'hidden', minWidth: 0 }),
  fileHead: css.class({
    display: 'flex',
    gap: 1,
    alignItems: 'baseline',
    paddingBlock: 0.75,
    paddingInline: 1.25,
    backgroundColor: 'bg-muted',
    fontSize: 'sm',
    minWidth: 0,
  }),
  path: css.class({ fontFamily: 'mono', overflowWrap: 'anywhere' }),
  lines: css.class({ overflowX: 'auto', fontFamily: 'mono', fontSize: 'sm' }),
  hunk: css.class({ paddingBlock: 0.25, paddingInline: 1.25, color: 'fg-muted', backgroundColor: 'bg-code', whiteSpace: 'pre' }),
  line: css.class({ display: 'grid', gridTemplateColumns: 'auto auto 1fr', alignItems: 'center', columnGap: 0.5, minWidth: 'max-content' }),
  added: css.class({ backgroundColor: 'success-subtle' }),
  deleted: css.class({ backgroundColor: 'bg-muted', color: 'danger-ink' }),
  number: css.class({ minWidth: '3.5em', justifyContent: 'flex-end', color: 'fg-subtle', fontFamily: 'mono' }),
  marker: css.class({ width: '1.25em', textAlign: 'center', color: 'fg-muted' }),
  text: css.class({ whiteSpace: 'pre', paddingRight: 1.25 }),
  comments: css.class({ display: 'grid', gap: 0.5, paddingBlock: 0.75, paddingInline: 1.25, backgroundColor: 'bg', fontFamily: 'sans', whiteSpace: 'normal' }),
  comment: css.class({ margin: 0, fontSize: 'sm', overflowWrap: 'anywhere' }),
  author: css.class({ color: 'fg-muted' }),
  field: css.class({
    width: '100%',
    minHeight: '4.5em',
    paddingBlock: 0.75,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    resize: 'vertical',
  }),
  row: css.class({ display: 'flex', justifyContent: 'flex-end', gap: 1, flexWrap: 'wrap' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
}

const marker = (line: DiffLine) => (line.kind === 'add' ? '+' : line.kind === 'delete' ? '−' : ' ')

const statusWords: Readonly<Record<string, string>> = {
  pending: 'waiting for you',
  reviewing: 'reviewer agent at work',
  accepted: 'accepted',
  'changes-requested': 'changes requested',
  rejected: 'rejected',
}

const view = defineView<Model, Message>((model, h) => {
  const review = model.review
  if (review === null) return h.div([h.Id('review-card-slot')], [])
  const open = isOpen(review)
  const additions = review.changes.files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = review.changes.files.reduce((sum, file) => sum + file.deletions, 0)

  const commentsAt = (file: DiffFile, line: number, side: 'new' | 'old') =>
    review.comments.filter(comment => comment.file === file.path && comment.line === line && comment.side === side)

  const commentView = (comment: ReviewComment) =>
    h.p(
      [h.Class(styles.comment), h.DataAttribute('comment', comment.id)],
      [h.span([h.Class(styles.author)], [`${comment.author}: `]), comment.body, ...(comment.delivered ? [h.span([h.Class(styles.author)], [' · sent'])] : [])],
    )

  const draftView = (draft: typeof Draft.Type) =>
    h.div(
      [h.Class(styles.comments)],
      [
        h.textarea([
          h.Id('review-comment-draft'),
          h.Class(styles.field),
          h.AriaLabel(`Comment on ${draft.file}:${draft.line}`),
          h.Placeholder(`Comment on ${draft.file}:${draft.line}`),
          h.Value(draft.text),
          h.OnInput(text => Message.TypedComment({ text })),
        ]),
        h.div(
          [h.Class(classes(styles.row, phoneTargets))],
          [
            Button.view(
              { label: 'Cancel', style: SecondaryStyle, onClick: Message.CancelledComment(), attributes: { button: [h.Id('review-comment-cancel')] } },
              h,
            ),
            Button.view(
              {
                label: 'Add comment',
                style: AcceptStyle,
                busy: model.busy,
                disabled: draft.text.trim() === '',
                onClick: Message.SubmittedComment(),
                attributes: { button: [h.Id('review-comment-add')] },
              },
              h,
            ),
          ],
        ),
      ],
    )

  const lineView = (file: DiffFile, line: DiffLine) => {
    const side = line.kind === 'delete' ? 'old' : 'new'
    const number = side === 'old' ? line.oldLine : line.newLine
    const below = number === null ? [] : commentsAt(file, number, side)
    const drafting = model.draft !== null && model.draft.file === file.path && model.draft.line === number && model.draft.side === side
    const numberCell =
      number === null
        ? h.span([h.Class(styles.number)], [])
        : Button.view(
            {
              label: String(number),
              style: LineStyle,
              disabled: !open,
              onClick: Message.OpenedLine({ file: file.path, line: number, side }),
              attributes: { button: [h.Class(styles.number), h.AriaLabel(`Comment on ${file.path}:${number}${side === 'old' ? ' (old)' : ''}`)] },
            },
            h,
          )
    return [
      h.div(
        [
          h.Class(classes(styles.line, line.kind === 'add' && styles.added, line.kind === 'delete' && styles.deleted)),
          h.DataAttribute('line', `${file.path}:${number ?? ''}`),
          h.DataAttribute('kind', line.kind),
        ],
        [numberCell, h.span([h.Class(styles.marker), h.AriaHidden(true)], [marker(line)]), h.span([h.Class(styles.text)], [line.text])],
      ),
      ...(below.length === 0 ? [] : [h.div([h.Class(styles.comments)], below.map(commentView))]),
      ...(drafting && model.draft !== null ? [draftView(model.draft)] : []),
    ]
  }

  const fileView = (file: DiffFile) =>
    h.div(
      [h.Class(styles.file), h.DataAttribute('file', file.path)],
      [
        h.div(
          [h.Class(styles.fileHead)],
          [
            h.span([h.Class(styles.path)], [file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`]),
            h.span([h.Class(styles.badge)], [file.status]),
            h.span([h.Class(styles.stats)], [`+${file.additions} −${file.deletions}`]),
          ],
        ),
        h.div(
          [h.Class(styles.lines)],
          file.hunks.flatMap(hunk => [h.div([h.Class(styles.hunk)], [hunk.header]), ...hunk.lines.flatMap(line => lineView(file, line))]),
        ),
      ],
    )

  return h.section(
    [h.Id('review-card'), h.Class(styles.card), h.DataAttribute('status', review.status), h.AriaLabelledBy('review-title')],
    [
      h.div(
        [h.Class(styles.head)],
        [
          h.h2([h.Id('review-title'), h.Class(styles.title)], [`Review · ${review.agent}`]),
          h.span([h.Id('review-status'), h.Class(styles.status)], [statusWords[review.status] ?? review.status]),
          h.span([h.Class(styles.stats)], [`${review.changes.files.length} files · +${additions} −${deletions}`]),
        ],
      ),
      ...(review.summary === '' ? [] : [h.p([h.Id('review-summary'), h.Class(styles.summary)], [review.summary])]),
      ...(review.commands.length === 0
        ? []
        : [
            h.ul(
              [h.Class(styles.commands), h.AriaLabel('Commands the agent ran')],
              review.commands.map(command =>
                h.li(
                  [h.Class(styles.command)],
                  [
                    h.span([h.Class(styles.badge)], [command.isTest ? 'test' : 'cmd', command.exitCode === null ? '' : ` · exit ${command.exitCode}`]),
                    h.code([h.Class(styles.commandText)], [command.command]),
                  ],
                ),
              ),
            ),
          ]),
      h.div([h.Id('review-diff'), h.Class(styles.commands)], review.changes.files.map(fileView)),
      ...(review.agentVerdict === null
        ? []
        : [h.p([h.Class(styles.note)], [`${review.agentVerdict.by}: ${review.agentVerdict.decision} — ${review.agentVerdict.summary}`])]),
      ...(open
        ? [
            h.textarea([
              h.Id('review-changes'),
              h.Class(styles.field),
              h.AriaLabel('Changes to request, or why you reject it'),
              h.Placeholder('Changes to request'),
              h.Value(model.changes),
              h.OnInput(text => Message.TypedChanges({ text })),
            ]),
            h.div(
              [h.Class(classes(styles.row, phoneTargets))],
              [
                Button.view(
                  {
                    label: 'Reject',
                    style: SecondaryStyle,
                    busy: model.busy,
                    onClick: Message.Decided({ decision: 'reject' }),
                    attributes: { button: [h.Id('review-reject')] },
                  },
                  h,
                ),
                Button.view(
                  {
                    label: 'Request changes',
                    style: SecondaryStyle,
                    busy: model.busy,
                    disabled: model.changes.trim() === '' && review.comments.every(comment => comment.delivered),
                    onClick: Message.Decided({ decision: 'changes' }),
                    attributes: { button: [h.Id('review-changes-send')] },
                  },
                  h,
                ),
                Button.view(
                  {
                    label: 'Accept',
                    style: AcceptStyle,
                    busy: model.busy,
                    onClick: Message.Decided({ decision: 'accept' }),
                    attributes: { button: [h.Id('review-accept')] },
                  },
                  h,
                ),
              ],
            ),
          ]
        : review.decidedBy === null
          ? []
          : [
              h.p(
                [h.Id('review-decided'), h.Class(styles.note)],
                [`${statusWords[review.status] ?? review.status} by ${review.decidedBy}${review.note === null ? '' : `: ${review.note}`}`],
              ),
            ]),
      ...(model.error === '' ? [] : [h.p([h.Id('review-error'), h.Class(inlineError), h.Role('alert')], [model.error])]),
    ],
  )
})

/** The review card: the thread's newest review (diff, commands, summary), line comments and the decision. */
export const ReviewCard = Bundle.make('ReviewCard', {
  Model,
  Message,
  init: () => ({ model: reviewCardInitial('') }),
  update,
  subscriptions,
  view,
})

export const reviewCardInitial = (threadId: string): Model => ({ threadId, review: null, draft: null, changes: '', busy: false, error: '' })

/** Keeps the card when the thread did not change (a new run on the same thread). */
export const reviewCardFor = (model: Model, threadId: string): Model => (model.threadId === threadId ? model : reviewCardInitial(threadId))
