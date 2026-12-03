import { Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Queue, Schema, Stream } from 'effect'
import { css } from '../design/css.ts'

/**
 * DSH's minimap as an Effect UI component, loaded with the first thread that has two turns: a mark per message a person
 * sent, the turn in view marked as such while the transcript scrolls. Hovering or focusing the rail opens the list of
 * those messages by their first words, the one in view highlighted; a press reports the message's element id, and the
 * thread panel scrolls to it.
 */

const Turn = Schema.Struct({ elementId: Schema.String, name: Schema.String })

const TurnRailProps = Schema.Struct({ turns: Schema.Array(Turn) })

const TurnRailMessage = UiSchema.TaggedEnum({ Pressed: { elementId: Schema.String }, Scrolled: { current: Schema.String } })

const TurnRailEvents = UiSchema.TaggedEnum({ Pressed: { elementId: Schema.String } })

/**
 * The turn in view: the last person's message whose top has passed the upper third of the transcript. Read on scroll,
 * once per frame, from the scroll box the rail sits beside; the ids are the rail's own marks.
 */
const WatchTurns = Mount.makeStream('WatchTurns', { args: {} }, (rail: HTMLElement) =>
  Stream.callback<string>(queue =>
    Effect.gen(function* () {
      // The scroll box is found on each read: the rail can mount before it sits in its panel.
      const scrollerOf = () => rail.closest('[data-thread-panel]')?.querySelector<HTMLElement>('[id^="thread-scroll"]') ?? null
      let frame = 0
      let last = ''
      const read = () => {
        frame = 0
        const scroller = scrollerOf()
        if (scroller === null) return
        const marks = rail.querySelectorAll<HTMLElement>('[data-turn-mark]')
        const line = scroller.getBoundingClientRect().top + scroller.clientHeight / 3
        let current = ''
        for (const mark of marks) {
          const target = document.getElementById(mark.dataset['turnMark'] ?? '')
          if (target !== null && target.getBoundingClientRect().top <= line) current = mark.dataset['turnMark'] ?? ''
        }
        // Scrolled to the end: the last turn is in view even when its message sits below the line.
        // The transcript scrolls from its end (column-reverse): its scrollTop is 0 there and negative above it.
        const fromEnd =
          getComputedStyle(scroller).flexDirection === 'column-reverse'
            ? Math.abs(scroller.scrollTop)
            : scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
        if (fromEnd <= 2) current = marks[marks.length - 1]?.dataset['turnMark'] ?? current
        // Scrolled above the first turn: the first one is the turn in view.
        if (current === '') current = marks[0]?.dataset['turnMark'] ?? ''
        if (current !== last) {
          last = current
          Queue.offerUnsafe(queue, current)
        }
      }
      const schedule = () => {
        if (frame === 0) frame = requestAnimationFrame(read)
      }
      // A scroll does not bubble: the capture phase hears the transcript's, whichever box it is by then.
      const onScroll = (event: Event) => {
        if (event.target === scrollerOf()) schedule()
      }
      // A new turn or a message drawn moves the line too, without a scroll: one read per frame at most.
      const changed = new MutationObserver(schedule)
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          document.addEventListener('scroll', onScroll, { capture: true, passive: true })
          changed.observe(document.body, { childList: true, subtree: true })
          schedule()
        }),
        () =>
          Effect.sync(() => {
            document.removeEventListener('scroll', onScroll, { capture: true })
            changed.disconnect()
            if (frame !== 0) cancelAnimationFrame(frame)
          }),
      )
      return yield* Effect.never
    }),
  ),
)

const styles = {
  rail: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    gap: 0.25,
    height: '100%',
    // The list opens on hover or focus anywhere in the rail, and stays while the pointer is on it.
    _hover: { '& > [data-part="turn-list"]': { visibility: 'visible', opacity: 1, transform: 'translateY(-50%)' } },
    '&:focus-within > [data-part="turn-list"]': { visibility: 'visible', opacity: 1, transform: 'translateY(-50%)' },
  }),
  mark: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    width: '20px',
    height: '10px',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    cursor: 'pointer',
    '&::after': { content: '""', width: '10px', height: '2px', borderRadius: 'full', backgroundColor: 'border-strong' },
    '&[data-current]::after': { width: '16px', backgroundColor: 'fg' },
    _hover: { '&::after': { width: '16px', backgroundColor: 'fg-muted' } },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
  list: css.class({
    position: 'absolute',
    top: '50%',
    right: '100%',
    zIndex: 5,
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    boxSizing: 'border-box',
    width: '260px',
    maxHeight: '60vh',
    overflowY: 'auto',
    margin: 0,
    padding: 0.75,
    listStyle: 'none',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    visibility: 'hidden',
    opacity: 0,
    transform: 'translate(4px, -50%)',
    transitionProperty: 'opacity, transform, visibility',
    transitionDuration: 'fast',
    transitionTimingFunction: 'out',
  }),
  entry: css.class({
    display: 'block',
    width: '100%',
    paddingBlock: 0.5,
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[data-current]': { color: 'fg', fontWeight: 'medium' },
  }),
}

const TurnRailDef = Html.component({
  name: 'TurnRail',
  props: TurnRailProps,
  model: Schema.Struct({ current: Schema.String }),
  message: TurnRailMessage,
  events: TurnRailEvents,
})

export const TurnRail = TurnRailDef.make({
  init: $ => $.set({ current: '' }),
  update: {
    Pressed: ($, { elementId }) => $.emit(TurnRailEvents.Pressed({ elementId })),
    Scrolled: ($, { current }) => $.evolve({ current }),
  },
  view: (h, model) =>
    h.nav
      .class(styles.rail)
      .attr('aria-label', 'Turns')
      .attr('data-part', 'turn-rail')
      .onMount(WatchTurns({}).pipe(Mount.map(current => TurnRailMessage.Scrolled({ current }))))
      .children(
        ...h.props.turns.map(turn =>
          h.button
            .key(turn.elementId)
            .attr('type', 'button')
            .class(styles.mark)
            .attr('data-turn-mark', turn.elementId)
            .attr('data-current', turn.elementId === model.current ? '' : undefined)
            .attr('aria-label', turn.name)
            .attr('aria-current', turn.elementId === model.current ? 'true' : undefined)
            .on('click', TurnRailMessage.Pressed({ elementId: turn.elementId })),
        ),
        h.ol
          .key('list')
          .class(styles.list)
          .attr('data-part', 'turn-list')
          .children(
            ...h.props.turns.map(turn =>
              h.li.key(turn.elementId).children(
                h.button
                  .attr('type', 'button')
                  .class(styles.entry)
                  .attr('data-turn-entry', turn.elementId)
                  .attr('data-current', turn.elementId === model.current ? '' : undefined)
                  .attr('title', turn.name)
                  // A pointer's way in: the marks are the keyboard's, so a turn is not in the tab order twice.
                  .attr('tabindex', '-1')
                  .on('click', TurnRailMessage.Pressed({ elementId: turn.elementId }))
                  .children(turn.name),
              ),
            ),
          ),
      ),
})
