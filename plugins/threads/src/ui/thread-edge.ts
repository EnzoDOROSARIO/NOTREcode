import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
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
 * far off), or what a jump under way waits for. They sit in a gutter the composer's column always keeps, so they cover neither the messages nor a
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
})

const ThreadEdgeMessage = UiSchema.TaggedEnum({
  Said: { views: Schema.Array(ThreadBandView) },
  PressedBottom: {},
  PressedOwn: {},
  PressedUrgent: {},
  Left: {},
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
})

const styles = {
  host: css.class({ display: 'contents' }),
  edge: css.class({
    position: 'absolute',
    top: '0px',
    insetInlineEnd: '24px',
    zIndex: 2,
    display: 'flex',
    boxSizing: 'border-box',
    maxWidth: 'calc(100% - 48px)',
    height: '28px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
    fontSize: 'xs',
    paneNarrow: { insetInlineEnd: '16px', maxWidth: 'calc(100% - 32px)' },
    phoneLayout: { height: '32px', fontSize: 'sm' },
    // The open Status is a sheet over the message box on a phone: the buttons stand whole on its top edge (`FollowLine`).
    '[data-phone] [data-part="thread-status"][data-open]:not(:has([data-dock-approval])) ~ * &': {
      top: 'auto',
      // Never higher than the sheet may be: its measured height is a frame late when the window gets lower (a phone's keyboard).
      bottom: 'calc(min(var(--status-sheet, 70dvh), 70dvh) + 4px)',
      zIndex: 39,
    },
    '&:not(:has(button))': { display: 'none' },
    // At the newest message the thread's line says it already, except in zen mode, which has no line.
    '&:not([data-away]):not([data-wb-zen] *)': { display: 'none' },
  }),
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
  },
  view: (h, model) => {
    const { away: reading, own, going, fresh, working, open, bottomId, urgentId, controls } = h.props
    // A jump asked for at the newest message is under way like one from further back, and Back to the newest ends it.
    const away = reading || going !== ''
    const urgent = ThreadBands.pick(model.views, 1).facts.find(fact => fact.state === 'failed' || fact.state === 'needs')
    const words = fresh > 0 ? `${String(fresh)} new` : working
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
            .attr('aria-label', words === '' ? 'Back to the newest message' : `${words}: back to the newest message`)
            .attr('data-tip', 'Back to the newest message')
            .on('click', ThreadEdgeMessage.PressedBottom())
            .children(
              h.span.class(iconMasks.arrowDown).attr('aria-hidden', 'true'),
              words !== '' && h.span.class(classes(fresh === 0 && styles.working)).children(words),
            ),
      )
    // Said once each, whatever is drawn: that something is new, never each count; what needs the person, never a clock.
    const announced = (key: string, text: string) => h.span.key(key).class(srOnly).attr('role', 'status').attr('data-announced', key).children(text)
    return h.div
      .class(styles.host)
      .children(edge, announced('new', away && fresh > 0 ? 'New messages below' : ''), announced('going', going), announced('urgent', urgent?.text ?? ''))
  },
})
