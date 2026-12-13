import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { type DiffFile, type DiffLine, Review, type ReviewComment } from '@notrecode/reviews/contracts'
import { Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { cardTones } from '../ui/card-tones.ts'
import { adoptDrawn } from './echoes.ts'
import { Decision, Draft, ReviewCardFacts, reviewCardChannels, Side } from './review-card-facts.ts'

/**
 * The review card as an Effect UI component (`plans/30-effect-ui.md`, 3b.4): the thread's newest review (diff,
 * commands, summary), its line comments and the decision. The thread panel keeps the review, because the page's
 * review commands and the ui-control snapshot read it; it publishes it on the tab's own channel
 * (`review-card-facts.ts`), and the card draws it and reports what the person did. The two text fields keep the
 * person's own typing ahead of the panel's draw (`echoes.ts`).
 */

const ReviewCardProps = Schema.Struct({
  /** The layout's panel id: the channel the thread panel publishes this tab's review on. */
  panel: Schema.String,
})

export const ReviewCardMessage = UiSchema.TaggedEnum({
  Received: { facts: ReviewCardFacts },
  OpenedLine: { file: Schema.String, line: Schema.Int, side: Side },
  TypedComment: { text: Schema.String },
  CancelledComment: {},
  SubmittedComment: {},
  TypedChanges: { text: Schema.String },
  Decided: { decision: Decision },
})

/** What the card asks the thread panel to do: the same messages its Foldkit card sent. */
export const ReviewCardEvents = UiSchema.TaggedEnum({
  OpenedLine: { file: Schema.String, line: Schema.Int, side: Side },
  TypedComment: { text: Schema.String },
  CancelledComment: {},
  SubmittedComment: {},
  TypedChanges: { text: Schema.String },
  Decided: { decision: Decision },
})

const ReviewCardModel = Schema.Struct({
  facts: ReviewCardFacts,
  /** The comment field as the person typed it, and the texts reported but not drawn back yet. */
  comment: Schema.String,
  commentEchoes: Schema.Array(Schema.String),
  changes: Schema.String,
  changesEchoes: Schema.Array(Schema.String),
})
type ReviewCardModel = typeof ReviewCardModel.Type

const fromFacts = (facts: typeof ReviewCardFacts.Type): ReviewCardModel => ({
  facts,
  comment: facts.draft?.text ?? '',
  commentEchoes: [],
  changes: facts.changes,
  changesEchoes: [],
})

const received = (model: ReviewCardModel, facts: typeof ReviewCardFacts.Type): ReviewCardModel => {
  const comment = adoptDrawn({ drawn: facts.draft?.text ?? '', field: model.comment, echoes: model.commentEchoes })
  const changes = adoptDrawn({ drawn: facts.changes, field: model.changes, echoes: model.changesEchoes })
  return { facts, comment: comment.field, commentEchoes: comment.echoes, changes: changes.field, changesEchoes: changes.echoes }
}

const isOpen = (review: Review | null) => review !== null && (review.status === 'pending' || review.status === 'reviewing')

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

const statusWords = {
  pending: 'waiting for you',
  reviewing: 'reviewer agent at work',
  accepted: 'accepted',
  'changes-requested': 'changes requested',
  rejected: 'rejected',
} satisfies Record<Review['status'], string>

const ReviewCardDef = Html.component({
  name: 'ReviewCard',
  props: ReviewCardProps,
  model: ReviewCardModel,
  message: ReviewCardMessage,
  events: ReviewCardEvents,
})

export const ReviewCard = ReviewCardDef.make({
  init: $ => $.set(fromFacts(reviewCardChannels.of($.props.panel).current())),
  subscriptions: $ => [
    Subscription.make('facts', reviewCardChannels.of($.props.panel).changes.pipe(Stream.map(facts => ReviewCardMessage.Received({ facts })))),
  ],
  update: {
    Received: ($, { facts }) => $.set(received($.model, facts)),
    OpenedLine: ($, line) => $.emit(ReviewCardEvents.OpenedLine(line)),
    TypedComment: ($, { text }) => $.evolve({ comment: text, commentEchoes: [...$.model.commentEchoes, text] }).emit(ReviewCardEvents.TypedComment({ text })),
    CancelledComment: $ => $.emit(ReviewCardEvents.CancelledComment()),
    SubmittedComment: $ => $.emit(ReviewCardEvents.SubmittedComment()),
    TypedChanges: ($, { text }) => $.evolve({ changes: text, changesEchoes: [...$.model.changesEchoes, text] }).emit(ReviewCardEvents.TypedChanges({ text })),
    Decided: ($, { decision }) => ($.model.facts.busy ? $ : $.emit(ReviewCardEvents.Decided({ decision }))),
  },
  view: (h, model) => {
    const facts = model.facts
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)
    const review = facts.review
    if (review === null) return h.div.attr('id', id('review-card-slot'))
    const open = isOpen(review)
    const additions = review.changes.files.reduce((sum, file) => sum + file.additions, 0)
    const deletions = review.changes.files.reduce((sum, file) => sum + file.deletions, 0)

    const button = (options: {
      readonly label: string
      readonly style: string
      readonly id?: string
      readonly busy?: boolean
      readonly disabled?: boolean
      readonly message: typeof ReviewCardMessage.Type
    }) =>
      h.button
        .attr('type', 'button')
        .attr('id', options.id === undefined ? undefined : id(options.id))
        .attr('aria-busy', options.busy === true ? 'true' : undefined)
        .disabled(options.busy === true || options.disabled === true)
        .class(options.style)
        .on('click', options.message)
        .children(options.label)

    const commentsAt = (file: DiffFile, line: number, side: 'new' | 'old') =>
      review.comments.filter(comment => comment.file === file.path && comment.line === line && comment.side === side)

    const commentView = (comment: ReviewComment) =>
      h.p
        .key(comment.id)
        .class(styles.comment)
        .attr('data-comment', comment.id)
        .children(
          h.span.class(styles.author).children(`${comment.author}: `),
          comment.body,
          ...(comment.delivered ? [h.span.class(styles.author).children(' · sent')] : []),
        )

    const draftView = (draft: typeof Draft.Type) =>
      h.div.class(styles.comments).children(
        h.textarea
          .attr('id', id('review-comment-draft'))
          .class(styles.field)
          .attr('aria-label', `Comment on ${draft.file}:${draft.line}`)
          .attr('placeholder', `Comment on ${draft.file}:${draft.line}`)
          .value(model.comment)
          .on('input', ({ value }) => ReviewCardMessage.TypedComment({ text: value })),
        h.div.class(classes(styles.row, phoneTargets)).children(
          button({ label: 'Cancel', style: buttonClasses.secondarySm, id: 'review-comment-cancel', message: ReviewCardMessage.CancelledComment() }),
          button({
            label: 'Add comment',
            style: buttonClasses.primarySm,
            id: 'review-comment-add',
            busy: facts.busy,
            disabled: model.comment.trim() === '',
            message: ReviewCardMessage.SubmittedComment(),
          }),
        ),
      )

    const lineView = (file: DiffFile, line: DiffLine, index: number) => {
      const side = line.kind === 'delete' ? 'old' : 'new'
      const number = side === 'old' ? line.oldLine : line.newLine
      const below = number === null ? [] : commentsAt(file, number, side)
      const drafting = facts.draft !== null && facts.draft.file === file.path && facts.draft.line === number && facts.draft.side === side
      const numberCell =
        number === null
          ? h.span.class(styles.number)
          : h.button
              .attr('type', 'button')
              .class(classes(buttonClasses.ghostXs, styles.number))
              .attr('aria-label', `Comment on ${file.path}:${number}${side === 'old' ? ' (old)' : ''}`)
              .disabled(!open)
              .on('click', ReviewCardMessage.OpenedLine({ file: file.path, line: number, side }))
              .children(String(number))
      return [
        h.div
          .key(`${file.path}:${index}`)
          .class(classes(styles.line, line.kind === 'add' && styles.added, line.kind === 'delete' && styles.deleted))
          .attr('data-line', `${file.path}:${number ?? ''}`)
          .attr('data-kind', line.kind)
          .children(numberCell, h.span.class(styles.marker).attr('aria-hidden', 'true').children(marker(line)), h.span.class(styles.text).children(line.text)),
        ...(below.length === 0
          ? []
          : [
              h.div
                .key(`${file.path}:${index}:comments`)
                .class(styles.comments)
                .children(...below.map(commentView)),
            ]),
        ...(drafting && facts.draft !== null ? [draftView(facts.draft)] : []),
      ]
    }

    const fileView = (file: DiffFile) =>
      h.div
        .key(file.path)
        .class(styles.file)
        .attr('data-file', file.path)
        .children(
          h.div
            .class(styles.fileHead)
            .children(
              h.span.class(styles.path).children(file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`),
              h.span.class(styles.badge).children(file.status),
              h.span.class(styles.stats).children(`+${file.additions} −${file.deletions}`),
            ),
          h.div
            .class(styles.lines)
            .children(
              ...file.hunks.flatMap((hunk, at) => [
                h.div.class(styles.hunk).children(hunk.header),
                ...hunk.lines.flatMap((line, index) => lineView(file, line, at * 100_000 + index)),
              ]),
            ),
        )

    return h.section
      .attr('id', id('review-card'))
      .class(classes(styles.card, cardTones.accent))
      .attr('data-status', review.status)
      .attr('aria-labelledby', id('review-title'))
      .children(
        h.div
          .class(styles.head)
          .children(
            h.h2.attr('id', id('review-title')).class(styles.title).children(`Review · ${review.agent}`),
            h.span.attr('id', id('review-status')).class(styles.status).children(statusWords[review.status]),
            h.span.class(styles.stats).children(`${review.changes.files.length} files · +${additions} −${deletions}`),
          ),
        ...(review.summary === '' ? [] : [h.p.attr('id', id('review-summary')).class(styles.summary).children(review.summary)]),
        ...(review.commands.length === 0
          ? []
          : [
              h.ul
                .class(styles.commands)
                .attr('aria-label', 'Commands the agent ran')
                .children(
                  ...review.commands.map((command, index) =>
                    h.li
                      .key(String(index))
                      .class(styles.command)
                      .children(
                        h.span.class(styles.badge).children(command.isTest ? 'test' : 'cmd', command.exitCode === null ? '' : ` · exit ${command.exitCode}`),
                        h.code.class(styles.commandText).children(command.command),
                      ),
                  ),
                ),
            ]),
        h.div
          .attr('id', id('review-diff'))
          .class(styles.commands)
          .children(...review.changes.files.map(fileView)),
        ...(review.agentVerdict === null
          ? []
          : [h.p.class(styles.note).children(`${review.agentVerdict.by}: ${review.agentVerdict.decision} — ${review.agentVerdict.summary}`)]),
        ...(open
          ? [
              h.textarea
                .attr('id', id('review-changes'))
                .class(styles.field)
                .attr('aria-label', 'Changes to request, or why you reject it')
                .attr('placeholder', 'Changes to request')
                .value(model.changes)
                .on('input', ({ value }) => ReviewCardMessage.TypedChanges({ text: value })),
              h.div.class(classes(styles.row, phoneTargets)).children(
                button({
                  label: 'Reject',
                  style: buttonClasses.secondarySm,
                  id: 'review-reject',
                  busy: facts.busy,
                  message: ReviewCardMessage.Decided({ decision: 'reject' }),
                }),
                button({
                  label: 'Request changes',
                  style: buttonClasses.secondarySm,
                  id: 'review-changes-send',
                  busy: facts.busy,
                  disabled: model.changes.trim() === '' && review.comments.every(comment => comment.delivered),
                  message: ReviewCardMessage.Decided({ decision: 'changes' }),
                }),
                button({
                  label: 'Accept',
                  style: buttonClasses.primarySm,
                  id: 'review-accept',
                  busy: facts.busy,
                  message: ReviewCardMessage.Decided({ decision: 'accept' }),
                }),
              ),
            ]
          : review.decidedBy === null
            ? []
            : [
                h.p
                  .attr('id', id('review-decided'))
                  .class(styles.note)
                  .children(`${statusWords[review.status]} by ${review.decidedBy}${review.note === null ? '' : `: ${review.note}`}`),
              ]),
        ...(facts.error === '' ? [] : [h.p.attr('id', id('review-error')).class(inlineError).attr('role', 'alert').children(facts.error)]),
      )
  },
})
