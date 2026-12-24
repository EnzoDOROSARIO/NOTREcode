import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { ThreadBands, ThreadBandView } from '@notrecode/runtime-contracts/thread-bands'
import { classes, srOnly, truncate } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Schema, Stream } from 'effect'
import { lineViews } from './line-views.ts'

/**
 * The buttons on the composer's top edge while the reader is back in the messages (plans/work/web-thread-ux.md RM-6): the
 * way back to the newest message, which says how many arrived since, and what failed or needs the person, by its name,
 * which opens Status. Between them, the way to the person's own last message (Telegram's and Slack's one press to a place
 * far off), or what a jump under way waits for. At the row's start stand Your messages (where `web.threadMarks` asks for it) and
 * Back after a jump. The row (`jumps` in `thread-panel-part.ts`) keeps its height, so they cover neither the messages nor a
 * draft and move nothing as they come and go. Zen mode drops the thread's line, so there the second one also shows at the
 * newest message.
 */

const ThreadEdgeProps = Schema.Struct({
  threadId: Schema.String,
  /** The reader is back in the messages. */
  away: Schema.Boolean,
  /** Messages that arrived since the reader left the newest one. */
  fresh: Schema.Number,
  /** The person sent a message in this thread: one press goes to the last one. */
  own: Schema.Boolean,
  /** What a jump under way waits for. Empty when none is. */
  going: Schema.String,
  /** What the run does, for a phone with nothing new to count: "Working". Empty at rest. */
  working: Schema.String,
  /** Status is open. */
  open: Schema.Boolean,
  /** The two buttons' ids, and the id of what the second one opens. */
  bottomId: Schema.String,
  urgentId: Schema.String,
  controls: Schema.String,
  /** The Your messages button, by its id, whether its list is open and how many messages it holds. */
  messages: Schema.NullOr(Schema.Struct({ id: Schema.String, open: Schema.Boolean, count: Schema.Number })),
  /** Back after a jump: when the turn it returns to began, and the moment its day is read against. */
  back: Schema.NullOr(Schema.Struct({ at: Schema.Number, now: Schema.Number })),
})

const ThreadEdgeMessage = UiSchema.TaggedEnum({
  Said: { views: Schema.Array(ThreadBandView) },
  PressedBottom: {},
  PressedOwn: {},
  PressedUrgent: {},
  Left: {},
  PressedMessages: {},
  PressedBack: {},
})

export const ThreadEdgeEvents = UiSchema.TaggedEnum({
  /** Back to the newest message. */
  Returned: {},
  /** To the person's own last message. */
  WentToOwn: {},
  /** What failed or needs the person was pressed: Status opens, or closes again. */
  PressedStatus: {},
  /** Escape on the second button: Status closes. */
  LeftStatus: {},
  /** Messages was pressed: its list opens, or closes again. */
  PressedMessages: {},
  /** Back to where the reader was before the jump. */
  PressedBack: {},
})

/** Which message Back goes to, by the day and the time the list gives it: a time the reader may never have seen, so only a hint says it. */
const backTip = (place: { readonly at: number; readonly now: number }): string | undefined => {
  if (place.at === 0) return undefined
  const time = TextKit.time(place)
  const day = TextKit.day(place)
  if (day === 'Today') return `The message of ${time}`
  return `The message of ${day === 'Yesterday' ? 'yesterday' : day}, ${time}`
}

const styles = {
  host: css.class({ display: 'contents' }),
  edge: css.class({
    position: 'relative',
    zIndex: 2,
    display: 'flex',
    boxSizing: 'border-box',
    // At the row's end; its words are cut before Your messages is.
    marginInlineStart: 'auto',
    minWidth: 0,
    height: '28px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
    fontSize: 'xs',
    phoneLayout: { height: '32px', fontSize: 'sm' },
    // The open Status is a sheet over the message box on a phone: the buttons stand whole on its top edge (`FollowLine`).
    '[data-phone] :has(> [data-part="thread-status"][data-open]):not(:has(> [data-part="thread-status"] [data-dock-approval])) &': {
      position: 'absolute',
      insetInlineEnd: '16px',
      maxWidth: 'calc(100% - 32px)',
      // Never higher than the sheet may be: its measured height is a frame late when the window gets lower (a phone's keyboard).
      bottom: 'calc(min(var(--status-sheet, 70dvh), 70dvh) + 4px)',
      zIndex: 39,
    },
    '&:not(:has(button))': { display: 'none' },
    // At the newest message the thread's line says it already, except in zen mode, which has no line.
    '&:not([data-away]):not([data-wb-zen] *)': { display: 'none' },
  }),
  jump: css.class({
    position: 'relative',
    zIndex: 2,
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.75,
    boxSizing: 'border-box',
    height: '28px',
    paddingBlock: 0,
    paddingInline: 1.25,
    // The same edge as the buttons at the row's end: bare words read as a caption of the message box.
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
    color: 'fg',
    fontSize: 'xs',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[aria-expanded="true"]': { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    // The finger's 44 px reaches up over the messages' end, as the edge's buttons do.
    phoneLayout: { height: '32px', fontSize: 'sm', '&::after': { content: '""', position: 'absolute', insetInline: 0, bottom: 0, height: '44px' } },
  }),
  count: css.class({ color: 'fg-muted' }),
  /** Back gives way before the edge's buttons leave a phone's screen: its last words are cut, never its first. */
  jumpBack: css.class({ flex: '0 1 auto', minWidth: '64px' }),
  /** Words a wide row has room for; a phone's and a narrow pane's keep the first ones. */
  roomy: css.class({ paneCompact: { display: 'none' }, phoneLayout: { display: 'none' } }),
  button: css.class({
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    minWidth: 0,
    paddingBlock: 0,
    paddingInline: 1.25,
    borderWidth: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    '& + button': { flex: 'none', borderInlineStartWidth: '1px', borderInlineStartStyle: 'solid', borderInlineStartColor: 'border' },
    // The finger's 44 px reaches up over the messages' end, not down over the message box.
    phoneLayout: { '&::after': { content: '""', position: 'absolute', insetInline: 0, bottom: 0, height: '44px' } },
  }),
  mark: css.class({
    flex: 'none',
    width: '7px',
    height: '7px',
    borderRadius: 'px',
    backgroundColor: 'danger',
    '&[data-state="needs"]': { backgroundColor: 'warning', transform: 'rotate(45deg)' },
  }),
  going: css.class({ alignSelf: 'center', minWidth: 0, paddingInline: 1.25, color: 'fg-muted' }),
  /** The run's state in a phone's button; a wider screen has it in sight elsewhere and keeps the bare arrow. */
  working: css.class({ display: 'none', phoneLayout: { display: 'inline' } }),
}

export const ThreadEdge = Html.component({
  name: 'ThreadEdge',
  props: ThreadEdgeProps,
  model: Schema.Struct({ views: Schema.Array(ThreadBandView) }),
  message: ThreadEdgeMessage,
  events: ThreadEdgeEvents,
}).make({
  init: $ => $.set({ views: lineViews.of($.props.threadId).current() }),
  // What the thread's line read last: it stays mounted at the end of the messages, so nothing is read twice.
  subscriptions: $ => [
    Subscription.make('said', $.props.threadId, id => lineViews.of(id).changes.pipe(Stream.map(views => ThreadEdgeMessage.Said({ views })))),
  ],
  update: {
    Said: ($, { views }) => $.evolve({ views }),
    PressedBottom: $ => $.emit(ThreadEdgeEvents.Returned()),
    PressedOwn: $ => $.emit(ThreadEdgeEvents.WentToOwn()),
    PressedUrgent: $ => $.emit(ThreadEdgeEvents.PressedStatus()),
    Left: $ => $.emit(ThreadEdgeEvents.LeftStatus()),
    PressedMessages: $ => $.emit(ThreadEdgeEvents.PressedMessages()),
    PressedBack: $ => $.emit(ThreadEdgeEvents.PressedBack()),
  },
  view: (h, model) => {
    const { away: reading, own, going, fresh, working, open, bottomId, urgentId, controls, messages, back } = h.props
    // A jump asked for at the newest message is under way like one from further back, and Back to the newest ends it.
    const away = reading || going !== ''
    const urgent = ThreadBands.pick(model.views, 1).facts.find(fact => fact.state === 'failed' || fact.state === 'needs')
    const words = fresh > 0 ? `${String(fresh)} new` : working
    const since = fresh > 0 ? ' since you scrolled up' : ''
    // The row holds the count's last words beside one other button, never beside two.
    const others = [urgent !== undefined, going !== '' || (away && own), messages !== null, back !== null].filter(Boolean).length
    const edge = h.div
      .class(styles.edge)
      .attr('data-part', 'thread-edge')
      .attr('data-away', away ? '' : undefined)
      .children(
        urgent !== undefined &&
          h.button
            .key('urgent')
            .attr('type', 'button')
            .attr('id', urgentId)
            .class(styles.button)
            .attr('data-band', urgent.id)
            .attr('data-tip', 'Show it in Status')
            .attr('aria-expanded', open ? 'true' : 'false')
            .attr('aria-controls', controls)
            .on('click', ThreadEdgeMessage.PressedUrgent())
            .on('keydown', ({ key }) => (key === 'Escape' && open ? ThreadEdgeMessage.Left() : undefined))
            .children(h.span.class(styles.mark).attr('data-state', urgent.state).attr('aria-hidden', 'true'), h.span.class(truncate).children(urgent.text)),
        going !== '' && h.span.key('going').class(classes(styles.going, truncate)).attr('data-part', 'thread-going').children(going),
        away &&
          own &&
          going === '' &&
          h.button
            .key('own')
            .attr('type', 'button')
            .attr('data-part', 'thread-own')
            .class(styles.button)
            .attr('data-tip', 'Go to your last message')
            .on('click', ThreadEdgeMessage.PressedOwn())
            .children(h.span.class(iconMasks.arrowUp).attr('aria-hidden', 'true'), h.span.class(truncate).children('Your last message')),
        away &&
          h.button
            .key('bottom')
            .attr('type', 'button')
            .attr('id', bottomId)
            .class(styles.button)
            .attr('aria-label', words === '' ? 'Back to the newest message' : `${words}${since}: back to the newest message`)
            .attr('data-tip', 'Back to the newest message')
            .on('click', ThreadEdgeMessage.PressedBottom())
            .children(
              h.span.class(iconMasks.arrowDown).attr('aria-hidden', 'true'),
              words !== '' &&
                h.span.class(classes(fresh === 0 && styles.working)).children(words, since !== '' && others < 2 && h.span.class(styles.roomy).children(since)),
            ),
      )
    // Said once each, whatever is drawn: that something is new, never each count; what needs the person, never a clock.
    const announced = (key: string, text: string) => h.span.key(key).class(srOnly).attr('role', 'status').attr('data-announced', key).children(text)
    return h.div.class(styles.host).children(
      messages !== null &&
        h.button
          .key('messages')
          .attr('type', 'button')
          .attr('id', messages.id)
          .attr('data-part', 'messages-open')
          .class(styles.jump)
          .attr('aria-haspopup', 'dialog')
          .attr('aria-expanded', String(messages.open))
          .attr('data-tip', 'What you wrote in this thread (G then M)')
          .on('click', ThreadEdgeMessage.PressedMessages())
          .children(h.span.class(iconMasks.list).attr('aria-hidden', 'true'), 'Your messages', h.span.class(styles.count).children(String(messages.count))),
      back !== null &&
        h.button
          .key('back')
          .attr('type', 'button')
          .attr('data-part', 'jump-back')
          .class(classes(styles.jump, styles.jumpBack))
          .attr('data-tip', backTip(back))
          .on('click', ThreadEdgeMessage.PressedBack())
          .children(
            h.span.class(iconMasks.arrowLeft).attr('aria-hidden', 'true'),
            h.span.class(truncate).children('Back', back.at !== 0 && h.span.class(classes(messages !== null && styles.roomy)).children(' to where you were')),
          ),
      edge,
      announced('new', away && fresh > 0 ? 'New messages below' : ''),
      announced('going', going),
      announced('urgent', urgent?.text ?? ''),
    )
  },
})
