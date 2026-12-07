import { Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Queue, Schema, Stream } from 'effect'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import { registryVersions, slotItems } from '@maocode/web-plugin/slot-items'
import { iconMasks } from '@maocode/web-plugin/icons'

/**
 * DSH's minimap as an Effect UI component (owner round 3, r3-img14), loaded with the first thread that has two turns: a
 * pill of marks, one per turn (a message a person sent and what answered it), the turn in view longer and darker while
 * the transcript scrolls; a turn that changed files is darker than one that only talked. Above it the filter keeps only
 * the turns that changed files, and ↑ ↓ step to the turn before or after the one in view. A mark's card (hover or focus)
 * names what the turn did, the person's words and the start of the answer, with what plugins put beside the kind
 * (`timeline.rail.meta`, `{ threadId, at }`: the turn's time); a press reports the message's element id, and the thread
 * panel scrolls to it.
 */

const Turn = Schema.Struct({
  elementId: Schema.String,
  /** The person's words, as the card's title. */
  title: Schema.String,
  /** The start of the answer, as the card's preview; `''` while none came. */
  preview: Schema.String,
  /** What the turn did, in DSH's words: \"Edited files\", \"Ran commands\", \"Used tools\", \"Answered\". */
  kind: Schema.String,
  /** It edited files: the filter keeps it, and its mark is darker. */
  changed: Schema.Boolean,
  /** When the person sent it (ms since the epoch). */
  at: Schema.Number,
})

const TurnRailProps = Schema.Struct({ threadId: Schema.String, turns: Schema.Array(Turn) })

const TurnRailMessage = UiSchema.TaggedEnum({
  Pressed: { elementId: Schema.String },
  Scrolled: { current: Schema.String },
  ToggledFilter: {},
  Stepped: { delta: Schema.Number },
  /** Plugin UI arrived: the cards read their slot again. */
  RegistryChanged: { version: Schema.Number },
})

const TurnRailEvents = UiSchema.TaggedEnum({ Pressed: { elementId: Schema.String } })

/**
 * The turn in view: the last person's message whose top has passed the upper third of the transcript. Read on scroll,
 * once per frame, from the scroll box the rail sits beside; the ids are the rail's own marks.
 */
export const WatchTurns = Mount.makeStream('WatchTurns', { args: {} }, (rail: HTMLElement) =>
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
  rail: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 0.5, height: '100%' }),
  // A quiet 24 px control above and below the pill: the filter, ↑ and ↓.
  control: css.class({
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
    width: '24px',
    height: '24px',
    padding: 0,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-pressed="true"]': { color: 'accent-ink', backgroundColor: 'accent-subtle' },
    '&:disabled': { opacity: 0.4, cursor: 'default' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
  up: css.class({ transform: 'rotate(180deg)' }),
  // DSH's pill: the marks on a rounded track, scrolling inside it when a long thread has more than fit.
  track: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 0.25,
    minHeight: 0,
    maxHeight: '100%',
    overflowY: 'auto',
    scrollbarWidth: 'none',
    paddingBlock: 1,
    paddingInline: 0.5,
    borderRadius: 'lg',
    backgroundColor: 'bg-muted',
  }),
  mark: css.class({
    position: 'relative',
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '10px',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    cursor: 'pointer',
    '&::after': { content: '""', width: '12px', height: '3px', borderRadius: 'full', backgroundColor: 'border-strong' },
    '&[data-changed]::after': { backgroundColor: 'fg-subtle' },
    '&[data-current]::after': { width: '18px', backgroundColor: 'fg' },
    // A pointer thickens the drawn tick and tints it; a finger must not, so it rides `hoverable`: `_hover` would compose
    // `&::after` into `::after:is(:hover, [data-hover])`, a pseudo-element that can never be hovered.
    hoverable: { '&:hover::after': { width: '18px', backgroundColor: 'fg-muted' } },
    _hover: { '& > [data-part="turn-card"]': { visibility: 'visible', opacity: 1, transform: 'translate(0, -50%)' } },
    '&:focus-visible > [data-part="turn-card"]': { visibility: 'visible', opacity: 1, transform: 'translate(0, -50%)' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
  // A mark's card, to the rail's left: the kind, the title in bold and two lines of the answer.
  card: css.class({
    position: 'fixed',
    zIndex: 30,
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    boxSizing: 'border-box',
    width: '300px',
    marginRight: 1,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    color: 'fg',
    textAlign: 'left',
    pointerEvents: 'none',
    visibility: 'hidden',
    opacity: 0,
    transform: 'translate(4px, -50%)',
    transitionProperty: 'opacity, transform, visibility',
    transitionDuration: 'fast',
    transitionTimingFunction: 'out',
  }),
  cardHead: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, color: 'fg-muted', fontSize: 'sm' }),
  cardTitle: css.class({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 'semibold', fontSize: 'md' }),
  // Two lines of the answer, as DSH's card shows.
  cardPreview: css.class({ maxHeight: '2lh', overflow: 'hidden', color: 'fg-muted', fontSize: 'sm' }),
}

/** The card sits left of its mark at the mark's height: placed on hover or focus, since the card is fixed. */
export const PlaceCard = Mount.makeStream('PlaceTurnCard', { args: {} }, (rail: HTMLElement) =>
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const place = (event: Event) => {
          const mark = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-turn-mark]') : null
          const card = mark?.querySelector<HTMLElement>('[data-part="turn-card"]')
          if (mark === null || mark === undefined || card === null || card === undefined) return
          const box = mark.getBoundingClientRect()
          card.style.top = `${box.top + box.height / 2}px`
          card.style.right = `${globalThis.innerWidth - box.left}px`
        }
        rail.addEventListener('pointerover', place)
        rail.addEventListener('focusin', place)
        return () => {
          rail.removeEventListener('pointerover', place)
          rail.removeEventListener('focusin', place)
        }
      }),
      remove => Effect.sync(remove),
    ).pipe(Effect.andThen(Effect.never)),
  ),
)

const TurnRailDef = Html.component({
  name: 'TurnRail',
  props: TurnRailProps,
  model: Schema.Struct({ current: Schema.String, changedOnly: Schema.Boolean, registry: Schema.Number }),
  message: TurnRailMessage,
  events: TurnRailEvents,
})

export const TurnRail = TurnRailDef.make({
  init: $ => $.set({ current: '', changedOnly: false, registry: 0 }),
  subscriptions: () => [Subscription.make('registry', registryVersions.pipe(Stream.map(version => TurnRailMessage.RegistryChanged({ version }))))],
  update: {
    RegistryChanged: ($, { version }) => $.evolve({ registry: version }),
    Pressed: ($, { elementId }) => $.emit(TurnRailEvents.Pressed({ elementId })),
    Scrolled: ($, { current }) => $.evolve({ current }),
    ToggledFilter: $ => $.evolve({ changedOnly: !$.model.changedOnly }),
    Stepped: ($, { delta }) => {
      const shown = $.props.turns.filter(turn => !$.model.changedOnly || turn.changed)
      const at = shown.findIndex(turn => turn.elementId === $.model.current)
      // From the turn in view; with none (or one the filter hides), ↑ goes to the last and ↓ to the first.
      const next = at === -1 ? (delta < 0 ? shown.at(-1) : shown[0]) : shown[at + delta]
      return next === undefined ? $ : $.emit(TurnRailEvents.Pressed({ elementId: next.elementId }))
    },
  },
  view: (h, model) => {
    const shown = h.props.turns.filter(turn => !model.changedOnly || turn.changed)
    const anyChanged = h.props.turns.some(turn => turn.changed)
    return h.nav
      .class(styles.rail)
      .attr('aria-label', 'Turns')
      .attr('data-part', 'turn-rail')
      .onMount(WatchTurns({}).pipe(Mount.map(current => TurnRailMessage.Scrolled({ current }))))
      .children(
        h.button
          .attr('type', 'button')
          .class(styles.control)
          .attr('data-part', 'turn-filter')
          .attr('aria-pressed', model.changedOnly ? 'true' : 'false')
          .attr('aria-label', model.changedOnly ? 'Show every turn' : 'Show only the turns that changed files')
          .attr('data-tip', model.changedOnly ? 'Show every turn' : 'Only turns that changed files')
          .disabled(!anyChanged && !model.changedOnly)
          .on('click', TurnRailMessage.ToggledFilter())
          .children(h.span.class(iconMasks.filter).attr('aria-hidden', 'true')),
        h.button
          .attr('type', 'button')
          .class(styles.control)
          .attr('data-part', 'turn-previous')
          .attr('aria-label', 'Previous turn')
          .attr('data-tip', 'Previous turn')
          .on('click', TurnRailMessage.Stepped({ delta: -1 }))
          .children(h.span.class(classes(iconMasks.chevronDown, styles.up)).attr('aria-hidden', 'true')),
        h.div
          .class(styles.track)
          .onMount(PlaceCard({}).pipe(Mount.map(() => Component.noop)))
          .children(
            ...shown.map(turn =>
              h.button
                .key(turn.elementId)
                .attr('type', 'button')
                .class(styles.mark)
                .attr('data-turn-mark', turn.elementId)
                .attr('data-current', turn.elementId === model.current ? '' : undefined)
                .attr('data-changed', turn.changed ? '' : undefined)
                .attr('aria-label', `${turn.kind}: ${turn.title}`)
                .attr('aria-current', turn.elementId === model.current ? 'true' : undefined)
                .on('click', TurnRailMessage.Pressed({ elementId: turn.elementId }))
                .children(
                  h.span
                    .class(styles.card)
                    .attr('data-part', 'turn-card')
                    .attr('aria-hidden', 'true')
                    .children(
                      h.span.class(styles.cardHead).children(
                        h.span.children(turn.kind),
                        ...slotItems(h, {
                          slot: 'timeline.rail.meta',
                          params: { threadId: h.props.threadId, at: String(turn.at) },
                          key: `rail-meta:${turn.elementId}`,
                          inline: true,
                        }),
                      ),
                      h.span.class(styles.cardTitle).children(turn.title),
                      ...(turn.preview === '' ? [] : [h.span.class(styles.cardPreview).children(turn.preview)]),
                    ),
                ),
            ),
          ),
        h.button
          .attr('type', 'button')
          .class(styles.control)
          .attr('data-part', 'turn-next')
          .attr('aria-label', 'Next turn')
          .attr('data-tip', 'Next turn')
          .on('click', TurnRailMessage.Stepped({ delta: 1 }))
          .children(h.span.class(iconMasks.chevronDown).attr('aria-hidden', 'true')),
      )
  },
})
