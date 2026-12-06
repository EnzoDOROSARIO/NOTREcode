import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { TextKit } from '@maocode/runtime-contracts/text'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { iconMasks } from '@maocode/web-plugin/icons'
import { Clock, Effect, Queue, Schema, Stream } from 'effect'
import { Comment, commentsAdd, commentsResolve, commentsWatch, ThreadComments } from '../contracts.ts'

/**
 * Comment, beside a message's Copy (`timeline.message.meta`): a speech bubble with the count of open discussions once
 * there are any, and the message's discussions in a popover (a sheet on a phone): the message's words on top (GitHub's
 * quoted line), each discussion with its replies, Resolve and Reply (Linear's comment thread), and one field at the foot
 * (Figma's comment popover). A person who may not comment (`canComment`) reads them and gets no field; with no
 * discussion they get no button at all. Every message of a thread follows one shared `comments.watch`.
 */

export const CommentsMessage = UiSchema.TaggedEnum({
  Configured: { threadId: Schema.String, messageId: Schema.String, excerpt: Schema.String },
  Watched: { answer: ThreadComments, now: Schema.Number },
  WatchFailed: { message: Schema.String },
  Toggled: {},
  Closed: {},
  Typed: { value: Schema.String },
  Sent: {},
  Replying: { root: Schema.String },
  CancelledReply: {},
  Resolved: { root: Schema.String, resolved: Schema.Boolean },
  Answered: { cleared: Schema.Boolean },
  Failed: { message: Schema.String },
})
export type CommentsMessage = typeof CommentsMessage.Type

/** The island's thread and message, read once from the slot's params. */
export class Configure extends Command.Service<Configure>()('comments/Configure', { args: {}, success: CommentsMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () =>
        Effect.succeed(
          CommentsMessage.Configured({ threadId: params['threadId'] ?? '', messageId: params['messageId'] ?? '', excerpt: params['excerpt'] ?? '' }),
        )
    }),
  )
}

const Write = Schema.Union([
  Schema.TaggedStruct('Add', { message: Schema.String, text: Schema.String, replyTo: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct('Resolve', { comment: Schema.String, resolved: Schema.Boolean }),
])

/** One write through the page's connection: its result comes back through the watch, so success only clears the field. */
export class WriteComment extends Command.Service<WriteComment>()('comments/WriteComment', {
  args: { threadId: Schema.String, write: Write },
  success: CommentsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId, write }) =>
        (write._tag === 'Add'
          ? client.invoke(
              commentsAdd,
              write.replyTo === null
                ? { thread: threadId, message: write.message, text: write.text }
                : { thread: threadId, message: write.message, text: write.text, replyTo: write.replyTo },
            )
          : client.invoke(commentsResolve, { thread: threadId, comment: write.comment, resolved: write.resolved })
        ).pipe(
          Effect.match({
            onSuccess: () => CommentsMessage.Answered({ cleared: write._tag === 'Add' }),
            onFailure: error => CommentsMessage.Failed({ message: `${describeError(error)}. Try again.` }),
          }),
        )
    }),
  )
}

/**
 * The thread's comments, shared by every message of the page: the client joins identical subscriptions into one and
 * replays what it already sent to a message drawn later (`replay`).
 */
const watched = Stream.unwrap(
  Effect.gen(function* () {
    const client = yield* KernelClient
    const thread = (yield* IslandParams)['threadId'] ?? ''
    if (thread === '') return Stream.empty
    return client
      .stream(commentsWatch, { thread }, { replay: true })
      .pipe(Stream.mapEffect(answer => Effect.map(Clock.currentTimeMillis, now => CommentsMessage.Watched({ answer, now }))))
  }),
).pipe(Stream.catchCause(cause => Stream.make(CommentsMessage.WatchFailed({ message: `The comments could not be read (${String(cause)}).` }))))

const Model = Schema.Struct({
  threadId: Schema.String,
  messageId: Schema.String,
  /** The message's words as the timeline draws them; a comment's own excerpt (its words when it was made) wins. */
  excerpt: Schema.String,
  /** This message's comments, oldest first; `null` until the watch answered: unknown, never "none". */
  comments: Schema.NullOr(Schema.Array(Comment)),
  canComment: Schema.Boolean,
  now: Schema.Number,
  open: Schema.Boolean,
  draft: Schema.String,
  /** The discussion the field replies in; null starts a new one. */
  replyTo: Schema.NullOr(Schema.String),
  sending: Schema.Boolean,
  error: Schema.String,
})
type Model = typeof Model.Type

/** The page's phone width (`@maocode/design` preset `phone`): the popover is a sheet there, placed by CSS alone. */
const phoneQuery = '(max-width: 767px)'

/**
 * Places the open popover under its trigger, kept inside the window, flipped above when there is no room below (the
 * annotations card's rule), and follows scroll and resize. A press outside or Escape closes it; closing gives the focus
 * back to the trigger, so a keyboard user stays on the message.
 */
export const Popover = Mount.makeStream('CommentsPopover', { args: {} }, (element: Element) =>
  Stream.callback<CommentsMessage>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const trigger = element.previousElementSibling
        const place = () => {
          if (!(element instanceof HTMLElement) || !(trigger instanceof HTMLElement)) return
          if (window.matchMedia(phoneQuery).matches) {
            element.style.removeProperty('left')
            element.style.removeProperty('top')
            return
          }
          const anchor = trigger.getBoundingClientRect()
          const width = element.offsetWidth
          const height = element.offsetHeight
          const left = Math.min(Math.max(8, anchor.right - width), window.innerWidth - width - 8)
          const below = anchor.bottom + 4
          const top = below + height > window.innerHeight - 8 && anchor.top - height - 4 > 8 ? anchor.top - height - 4 : below
          element.style.left = `${String(Math.round(left))}px`
          element.style.top = `${String(Math.round(top))}px`
        }
        const onPointer = (event: PointerEvent) => {
          if (event.target instanceof Node && !element.contains(event.target) && !(trigger?.contains(event.target) ?? false))
            Queue.offerUnsafe(queue, CommentsMessage.Closed())
        }
        const onKey = (event: KeyboardEvent) => {
          if (event.key === 'Escape') Queue.offerUnsafe(queue, CommentsMessage.Closed())
        }
        place()
        const field = element.querySelector('textarea')
        if (field instanceof HTMLTextAreaElement) field.focus({ preventScroll: true })
        document.addEventListener('pointerdown', onPointer, true)
        document.addEventListener('keydown', onKey)
        window.addEventListener('scroll', place, true)
        window.addEventListener('resize', place)
        return () => {
          document.removeEventListener('pointerdown', onPointer, true)
          document.removeEventListener('keydown', onKey)
          window.removeEventListener('scroll', place, true)
          window.removeEventListener('resize', place)
          const focused = document.activeElement
          if (trigger instanceof HTMLElement && (focused === null || focused === document.body || element.contains(focused)))
            trigger.focus({ preventScroll: true })
        }
      }),
      remove => Effect.sync(remove),
    ).pipe(Effect.andThen(Effect.never)),
  ),
)

/** Two lines of the message's words, then an ellipsis (the board's card title). */
const clampTwo = { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: '2', overflow: 'hidden' } as const

const styles = {
  wrap: css.class({ position: 'relative', display: 'inline-flex', alignItems: 'center' }),
  // The timeline's own message action (Copy): the same height, padding and quiet ink, so the row reads as one toolbar.
  trigger: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    font: 'inherit',
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-expanded="true"]': { backgroundColor: 'bg-hover', color: 'fg' },
    '&[data-open-count]': { color: 'accent' },
    phone: { minHeight: '44px', minWidth: '44px', justifyContent: 'center' },
  }),
  popover: css.class({
    position: 'fixed',
    zIndex: '30',
    boxSizing: 'border-box',
    width: 'min(400px, calc(100vw - 16px))',
    maxHeight: 'min(70vh, 560px)',
    display: 'flex',
    flexDirection: 'column',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    color: 'fg',
    fontSize: 'sm',
    textAlign: 'left',
    fontVariantNumeric: 'normal',
    animation: 'enter 160ms cubic-bezier(0.23, 1, 0.32, 1)',
    // A sheet on a phone: the window's width at its foot, as the page's other phone sheets.
    phone: { left: 0, right: 0, bottom: 0, top: 'auto', width: '100%', maxHeight: '80vh', borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  }),
  head: css.class({
    display: 'flex',
    alignItems: 'flex-start',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  excerpt: css.class(clampTwo, {
    flex: '1 1 auto',
    minWidth: 0,
    margin: 0,
    paddingInlineStart: '8px',
    borderInlineStartWidth: '2px',
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: 'border-strong',
    color: 'fg-muted',
    lineHeight: 'tight',
    overflowWrap: 'anywhere',
  }),
  close: css.class({ phone: { width: '44px', height: '44px' } }),
  body: css.class({ flex: '1 1 auto', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1, padding: 1 }),
  discussions: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1 }),
  discussion: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    '&[data-resolved="true"]': { backgroundColor: 'transparent' },
  }),
  comment: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  reply: css.class({ paddingInlineStart: '12px' }),
  byline: css.class({ display: 'flex', alignItems: 'baseline', gap: 0.75, minWidth: 0 }),
  author: css.class({ fontWeight: 'semibold', color: 'fg', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }),
  age: css.class({ color: 'fg-subtle', fontSize: 'xs', whiteSpace: 'nowrap' }),
  text: css.class({ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 'normal' }),
  actions: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }),
  resolvedLine: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: 'fg-subtle', fontSize: 'xs' }),
  empty: css.class({ margin: 0, paddingBlock: 1, color: 'fg-subtle', textAlign: 'center' }),
  foot: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    padding: 1,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
  }),
  replying: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, color: 'fg-muted', fontSize: 'xs' }),
  field: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '56px',
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    resize: 'vertical',
    _focus: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    // 16 px keeps iOS from zooming the page when the field takes the keys.
    phone: { fontSize: 'md' },
  }),
  send: css.class({ alignSelf: 'flex-end', phone: { minHeight: '44px' } }),
  error: css.class({ margin: 0, color: 'danger-ink', fontSize: 'xs' }),
}

const nameOf = (comment: Comment) => comment.author.name ?? comment.author.id

/** A message's discussions: each first comment with its replies, in the order they started. */
const discussionsOf = (comments: ReadonlyArray<Comment>) =>
  comments.filter(comment => comment.parent === null).map(root => ({ root, replies: comments.filter(comment => comment.parent === root.id) }))

const openCount = (comments: ReadonlyArray<Comment>) => comments.filter(comment => comment.parent === null && comment.resolvedAt === null).length

const commentView = (h: Html.H<CommentsMessage>, model: Model, comment: Comment, reply: boolean) =>
  h.div
    .key(comment.id)
    .class(reply ? `${styles.comment} ${styles.reply}` : styles.comment)
    .attr('data-comment', comment.id)
    .children(
      h.div.class(styles.byline).children(
        h.span.class(styles.author).attr('data-comment-author', '').children(nameOf(comment)),
        h.time
          .class(styles.age)
          .attr('datetime', new Date(comment.createdAt).toISOString())
          .children(TextKit.age({ now: model.now, at: comment.createdAt, style: 'detail' })),
      ),
      h.p.class(styles.text).attr('data-comment-text', '').children(comment.text),
    )

const discussionView = (h: Html.H<CommentsMessage>, model: Model, discussion: { readonly root: Comment; readonly replies: ReadonlyArray<Comment> }) => {
  const root = discussion.root
  const resolved = root.resolvedAt !== null
  const resolver = root.resolvedBy === null ? '' : ` by ${root.resolvedBy.name ?? root.resolvedBy.id}`
  return h.li
    .key(root.id)
    .class(styles.discussion)
    .attr('data-discussion', root.id)
    .attr('data-resolved', resolved ? 'true' : 'false')
    .children(
      commentView(h, model, root, false),
      ...discussion.replies.map(reply => commentView(h, model, reply, true)),
      h.div.class(styles.actions).children(
        resolved
          ? h.span
              .class(styles.resolvedLine)
              .attr('data-discussion-resolved', '')
              .children(h.span.class(iconMasks.circleCheck).attr('aria-hidden', 'true'), `Resolved${resolver}`)
          : null,
        model.canComment && !resolved
          ? h.button
              .attr('type', 'button')
              .class(buttonClasses.ghostXs)
              .attr('data-discussion-reply', root.id)
              .on('click', CommentsMessage.Replying({ root: root.id }))
              .children('Reply')
          : null,
        model.canComment
          ? h.button
              .attr('type', 'button')
              .class(buttonClasses.ghostXs)
              .attr('data-discussion-resolve', resolved ? 'reopen' : 'resolve')
              .on('click', CommentsMessage.Resolved({ root: root.id, resolved: !resolved }))
              .children(resolved ? 'Reopen' : 'Resolve')
          : null,
      ),
    )
}

const popoverView = (h: Html.H<CommentsMessage>, model: Model, comments: ReadonlyArray<Comment>) => {
  const discussions = discussionsOf(comments)
  // Open discussions first, resolved ones after (GitHub folds them under the open conversations).
  const ordered = [...discussions.filter(entry => entry.root.resolvedAt === null), ...discussions.filter(entry => entry.root.resolvedAt !== null)]
  const replyingTo = model.replyTo === null ? undefined : comments.find(comment => comment.id === model.replyTo)
  const excerpt = comments[0]?.anchor.excerpt ?? model.excerpt
  return h.div
    .class(styles.popover)
    .attr('data-comments', 'popover')
    .attr('role', 'dialog')
    .attr('aria-label', 'Comments on this message')
    .onMount(Popover({}))
    .children(
      h.div
        .class(styles.head)
        .children(
          excerpt === '' ? h.p.class(styles.excerpt).children('Comments') : h.p.class(styles.excerpt).attr('data-comments-excerpt', '').children(excerpt),
          h.button
            .attr('type', 'button')
            .class(`${buttonClasses.iconSm} ${styles.close}`)
            .attr('aria-label', 'Close comments')
            .attr('data-comments', 'close')
            .on('click', CommentsMessage.Closed())
            .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
        ),
      h.div.class(styles.body).children(
        ordered.length === 0
          ? h.p.class(styles.empty).children('No comments yet')
          : h.ol
              .class(styles.discussions)
              .attr('aria-label', 'Discussions')
              .children(...ordered.map(entry => discussionView(h, model, entry))),
      ),
      model.canComment
        ? h.div.class(styles.foot).children(
            replyingTo === undefined
              ? null
              : h.div
                  .class(styles.replying)
                  .attr('data-comments', 'replying')
                  .children(
                    `Replying to ${nameOf(replyingTo)}`,
                    h.button
                      .attr('type', 'button')
                      .class(buttonClasses.ghostXs)
                      .attr('aria-label', 'Start a new discussion instead')
                      .on('click', CommentsMessage.CancelledReply())
                      .children('×'),
                  ),
            h.textarea
              .class(styles.field)
              .attr('data-comments', 'field')
              .attr('aria-label', replyingTo === undefined ? 'Comment on this message' : `Reply to ${nameOf(replyingTo)}`)
              .attr('placeholder', replyingTo === undefined ? 'Comment · people only' : 'Reply · people only')
              .value(model.draft)
              .on('input', ({ value }) => CommentsMessage.Typed({ value }))
              .on(
                'keydown',
                ({ key, shift, composing }) => {
                  if (composing) return undefined
                  if (key === 'Enter' && !shift) return CommentsMessage.Sent()
                  return undefined
                },
                { preventDefault: true },
              ),
            model.error === '' ? null : h.p.class(styles.error).attr('role', 'alert').children(model.error),
            h.button
              .attr('type', 'button')
              .class(`${buttonClasses.primarySm} ${styles.send}`)
              .attr('data-comments', 'send')
              .attr('disabled', model.sending || model.draft.trim() === '' ? '' : undefined)
              .on('click', CommentsMessage.Sent())
              .children(replyingTo === undefined ? 'Comment' : 'Reply'),
          )
        : model.error === ''
          ? null
          : h.p.class(styles.error).attr('role', 'alert').children(model.error),
    )
}

/** The island's state machine, without its services: what a scene test drives. */
export const commentsComponent = Html.component({ name: 'MessageComments', model: Model, message: CommentsMessage, events: IslandEvents }).make({
  init: $ =>
    $.set({
      threadId: '',
      messageId: '',
      excerpt: '',
      comments: null,
      canComment: false,
      now: 0,
      open: false,
      draft: '',
      replyTo: null,
      sending: false,
      error: '',
    }).run(Configure.make()),
  subscriptions: () => [Subscription.make('comments', watched)],
  update: {
    Configured: ($, { threadId, messageId, excerpt }) => $.evolve({ threadId, messageId, excerpt }),
    Watched: ($, { answer, now }) => {
      const comments = answer.comments.filter(comment => comment.anchor.id === $.model.messageId)
      const replyTo =
        $.model.replyTo !== null && comments.some(comment => comment.id === $.model.replyTo && comment.resolvedAt === null) ? $.model.replyTo : null
      return $.evolve({ comments, canComment: answer.canComment, now, replyTo })
    },
    WatchFailed: ($, { message }) => $.evolve({ error: message }),
    Toggled: $ => $.evolve({ open: !$.model.open, error: '' }),
    Closed: $ => $.evolve({ open: false, replyTo: null, error: '' }),
    Typed: ($, { value }) => $.evolve({ draft: value }),
    Sent: $ => {
      const text = $.model.draft.trim()
      if (text === '' || $.model.sending) return $.evolve({})
      return $.evolve({ sending: true, error: '' }).run(
        WriteComment.make({ threadId: $.model.threadId, write: { _tag: 'Add', message: $.model.messageId, text, replyTo: $.model.replyTo } }),
      )
    },
    Replying: ($, { root }) => $.evolve({ replyTo: root }),
    CancelledReply: $ => $.evolve({ replyTo: null }),
    Resolved: ($, { root, resolved }) => $.run(WriteComment.make({ threadId: $.model.threadId, write: { _tag: 'Resolve', comment: root, resolved } })),
    Answered: ($, { cleared }) => (cleared ? $.evolve({ sending: false, draft: '', replyTo: null, error: '' }) : $.evolve({ error: '' })),
    Failed: ($, { message }) => $.evolve({ sending: false, error: message }),
  },
  view: (h, model) => {
    const comments = model.comments
    // Unknown, or nothing to read and nothing this person may write: no button, the row keeps no empty slot.
    if (comments === null || (comments.length === 0 && !model.canComment)) return h.span.attr('data-comments', 'none').attr('hidden', '')
    const open = openCount(comments)
    const label = open === 0 ? (comments.length === 0 ? 'Comment' : 'Comments, all resolved') : open === 1 ? '1 open comment' : `${String(open)} open comments`
    const trigger = h.button
      .attr('type', 'button')
      .class(styles.trigger)
      .attr('data-comments', 'open')
      .attr('aria-label', label)
      .attr('data-tip', open === 0 ? 'Comment' : label)
      .attr('aria-haspopup', 'dialog')
      .attr('aria-expanded', model.open ? 'true' : 'false')
      .attr('data-open-count', open === 0 ? undefined : String(open))
      .on('click', CommentsMessage.Toggled())
      .children(h.span.class(iconMasks.chat).attr('aria-hidden', 'true'), open === 0 ? '' : String(open))
    // A message with open discussions keeps its actions in view (`data-meta-pinned`), as a reply count stays visible.
    return h.span
      .class(styles.wrap)
      .attr('data-meta-pinned', open === 0 ? undefined : '')
      .children(trigger, model.open ? popoverView(h, model, comments) : null)
  },
})

/** The island the page loads: each message reads its own params (`local`). */
export default {
  component: commentsComponent.pipe(Component.provide([Configure.layer, WriteComment.layer], { local: true })),
  events: IslandEvents,
} satisfies IslandModule
