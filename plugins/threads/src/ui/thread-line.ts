import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { ThreadBands, ThreadBandView, uiThreadBands, uiThreadBandsChanges } from '@notrecode/runtime-contracts/thread-bands'
import { KernelClient } from '@notrecode/web-plugin/client'
import { composerAnswers } from '@notrecode/web-plugin/composer-answers'
import { classes, truncate } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { textShimmer } from '@notrecode/web-plugin/text-shimmer'
import { Effect, Schema, Stream } from 'effect'
import { lineViews } from './line-views.ts'

/**
 * What the bands above the composer say while they are folded, in one line at the end of the messages (owner 2026-12-22,
 * plans/work/web-thread-ux.md RM-2, RM-3): at the left what failed or needs the person in its own colour, the turn at
 * work, then what else runs; at the right the counts of what is quiet ("1 goal paused · 2 automations · 3 queued"). A
 * press shows the bands again. Every band's word comes from its own data (`ThreadBand`), so a plugin the line never heard
 * of is said as the built-in ones are.
 */

const ThreadLineProps = Schema.Struct({
  threadId: Schema.NonEmptyString,
  /** Changes with what this page itself knows moved (a message queued, a tool that ended, the turn): the bands are read again. */
  version: Schema.String,
  /** The bands are shown. */
  open: Schema.Boolean,
  /** The button's id, where the focus returns, and the id of the bands it shows. */
  id: Schema.String,
  controls: Schema.String,
  /** The tab that draws it: a question docked on its message box is read from that tab's channel. */
  panel: Schema.optionalKey(Schema.String),
  /** The run's own question or request sits on the message box, right under this line. */
  asks: Schema.optionalKey(Schema.Boolean),
  /** The turn at work: how long it runs, and the command or thought it is in (`''` for none). Absent at rest. */
  working: Schema.optionalKey(Schema.Struct({ clock: Schema.String, tool: Schema.String, thought: Schema.String })),
})

const ThreadLineModel = Schema.Struct({
  views: Schema.Array(ThreadBandView),
  /** Reads asked by a watch or by the clock, beside the version's own. */
  round: Schema.Number,
  /** A question is docked on this tab's message box. */
  docked: Schema.Boolean,
})

export const ThreadLineMessage = UiSchema.TaggedEnum({
  Read: { threadId: Schema.String, views: Schema.Array(ThreadBandView) },
  Refresh: {},
  Docked: { docked: Schema.Boolean },
  Pressed: {},
  Left: {},
})

export const ThreadLineEvents = UiSchema.TaggedEnum({
  /** The line was pressed: the bands show, or fold again. */
  Pressed: {},
  /** Escape on the line: the bands fold. */
  Left: {},
})

const styles = {
  line: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minWidth: 0,
    height: '32px',
    margin: 0,
    paddingBlock: 0,
    paddingInline: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    phone: { height: '44px' },
    // Zen keeps the messages and the composer (RM-7): what failed or needs the person is on the composer's edge
    // (`thread-edge.ts`), which reads the facts this line goes on reading.
    '[data-wb-zen] &': { display: 'none' },
  }),
  /** Two facts, one on a phone or in a pane as narrow: each width draws its own pick, so "2 more" is right in both. */
  wide: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    flex: '0 1 auto',
    minWidth: 0,
    paneNarrow: { display: 'none' },
    phone: { display: 'none' },
  }),
  narrow: css.class({
    display: 'none',
    alignItems: 'center',
    gap: 1,
    flex: '0 1 auto',
    minWidth: 0,
    paneNarrow: { display: 'flex' },
    phone: { display: 'flex' },
  }),
  fact: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    minWidth: 0,
    // What waits on the person leads the line in its own colour (owner 2026-12-24).
    '&[data-state="failed"]': { color: 'danger-ink', fontWeight: 'semibold' },
    '&[data-state="needs"]': { color: 'warning-ink', fontWeight: 'semibold' },
  }),
  working: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.75, flex: '0 1 auto', minWidth: 0 }),
  workingWord: css.class({ flex: 'none', color: 'fg', fontWeight: 'semibold' }),
  clock: css.class({ flex: 'none', fontVariantNumeric: 'tabular-nums' }),
  thought: css.class({ minWidth: 0, color: 'fg-subtle', fontStyle: 'italic' }),
  mark: css.class({
    flex: 'none',
    width: '7px',
    height: '7px',
    borderRadius: 'round',
    backgroundColor: 'accent',
    // The shape says it too, for a reader who does not tell red from amber.
    '&[data-state="failed"]': { borderRadius: 'px', backgroundColor: 'danger' },
    '&[data-state="needs"]': { borderRadius: 'px', backgroundColor: 'warning', transform: 'rotate(45deg)' },
  }),
  more: css.class({ flex: 'none', color: 'fg-subtle' }),
  // One line high, filled from its end: a count with no room wraps under it, out of sight. The queue comes first in the
  // DOM, so the goal is the first to go and the queue stays (RM-3).
  counts: css.class({
    display: 'flex',
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    flex: '1 1 0',
    minWidth: '5rem',
    height: '20px',
    color: 'fg',
    overflow: 'hidden',
    fontVariantNumeric: 'tabular-nums',
  }),
  count: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    height: '20px',
    flex: 'none',
    whiteSpace: 'nowrap',
    '&:not(:first-child)::after': { content: '"·"', marginInline: 0.75, color: 'fg-subtle' },
  }),
  // Beside a turn at work a narrow line has room for one count: the queue.
  countWide: css.class({ paneNarrow: { display: 'none' }, phone: { display: 'none' } }),
  chevron: css.class({ flex: 'none', color: 'fg-subtle', '[aria-expanded="true"] > &': { transform: 'rotate(90deg)' } }),
}

/** One read of the bands. A read that fails, or a server without it, changes nothing: the line is never an error. */
const read = ([threadId, version, round]: readonly [string, string, number]) =>
  Stream.fromEffect(
    // Several things move at once when a turn ends (the run, the queue, the last tool): one read answers them all.
    Effect.sleep(lineViews.read(threadId) || version !== '' || round > 0 ? '250 millis' : 0).pipe(
      Effect.andThen(KernelClient.use(client => client.invoke(uiThreadBands, { threadId }))),
      Effect.timeout('15 seconds'),
      Effect.map(views => ThreadLineMessage.Read({ threadId, views })),
    ),
  ).pipe(Stream.catch(() => Stream.empty))

/** A change a band watches, at most every half second. */
const watched = (threadId: string) =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(uiThreadBandsChanges, { threadId })))).pipe(
    Stream.debounce('500 millis'),
    Stream.map(() => ThreadLineMessage.Refresh()),
    Stream.catch(() => Stream.empty),
  )

/** What changed elsewhere and no band watches (an automation another page armed). */
const every30s = Stream.tick('30 seconds').pipe(
  Stream.drop(1),
  Stream.map(() => ThreadLineMessage.Refresh()),
)

/** Whether a question is docked on this tab's message box; two tabs of a thread each ask their own. */
const dockedIn = (panel: string) =>
  composerAnswers.of(panel).changes.pipe(
    Stream.map(answer => answer.asked !== null),
    Stream.changes,
    Stream.map(docked => ThreadLineMessage.Docked({ docked })),
  )

export const ThreadLine = Html.component({
  name: 'ThreadLine',
  props: ThreadLineProps,
  model: ThreadLineModel,
  message: ThreadLineMessage,
  events: ThreadLineEvents,
}).make({
  init: $ => $.set({ views: lineViews.of($.props.threadId).current(), round: 0, docked: composerAnswers.of($.props.panel ?? '').current().asked !== null }),
  subscriptions: $ => [
    Subscription.make('read', [$.props.threadId, $.props.version, $.model.round] as const, read),
    Subscription.make('watched', $.props.threadId, watched),
    Subscription.make('every', every30s),
    Subscription.make('docked', $.props.panel ?? '', dockedIn),
  ],
  update: {
    Read: ($, { threadId, views }) => {
      lineViews.of(threadId).publish(views)
      return threadId === $.props.threadId ? $.evolve({ views }) : $.evolve({})
    },
    Docked: ($, { docked }) => $.evolve({ docked }),
    Refresh: $ => $.evolve({ round: $.model.round + 1 }),
    Pressed: $ => $.emit(ThreadLineEvents.Pressed()),
    Left: $ => $.emit(ThreadLineEvents.Left()),
  },
  view: (h, model) => {
    const { open, id, controls } = h.props
    // A question sits right under this line (owner 2026-12-24): what runs steps aside, what needs the person and the counts stay.
    const asks = (h.props.asks === true || model.docked) && !open
    const working = asks ? undefined : h.props.working
    const views = asks ? model.views.filter(view => view.state !== 'live') : model.views
    // Nothing to say, no line; it stays while its bands are open, so the way to fold them does not vanish.
    if (views.length === 0 && !open && working === undefined) return h.span.attr('hidden', '')
    const urgent = model.views.filter(view => view.state === 'failed' || view.state === 'needs')
    /** The turn at work: one fact among the others, after what needs the person. A narrow line drops its thought. */
    const turn = (alone: boolean, narrow: boolean) =>
      working === undefined
        ? []
        : [
            h.span
              .key('working')
              .class(styles.working)
              .attr('data-part', 'line-working')
              .children(
                h.span.class(styles.mark).attr('data-state', 'live').attr('aria-hidden', 'true'),
                h.span.class(styles.workingWord).children(h.span.class(textShimmer).attr('data-shimmer', '').children('Working')),
                working.clock !== '' &&
                  h.span
                    .class(styles.clock)
                    .attr('data-part', 'working-clock')
                    .children(alone ? `for ${working.clock}` : working.clock),
                working.tool !== '' && (alone || !narrow) && h.span.class(truncate).attr('data-part', 'working-tool').children(working.tool),
                working.thought !== '' && !narrow && h.span.class(classes(styles.thought, truncate)).children(working.thought),
              ),
          ]
    const facts = (room: number, place: string) => {
      const narrow = room === 1
      // One need and the turn at work fill a narrow line: what else runs is in the bands, a press away.
      const line = ThreadBands.pick(narrow && working !== undefined ? urgent : views, room)
      const drawn = line.facts.map(fact =>
        h.span
          .key(fact.id)
          .class(styles.fact)
          .attr('data-band', fact.id)
          .attr('data-state', fact.state)
          .children(h.span.class(styles.mark).attr('data-state', fact.state).attr('aria-hidden', 'true'), h.span.class(truncate).children(fact.text)),
      )
      // `pick` puts what failed or needs the person first; the turn at work comes right after it.
      const leading = Math.min(urgent.length, drawn.length)
      return h.span
        .key(`facts:${String(room)}`)
        .class(place)
        .attr('data-facts', String(room))
        .children(
          ...drawn.slice(0, leading),
          ...turn(leading === 0, narrow),
          ...drawn.slice(leading),
          line.more !== null && h.span.key('more').class(styles.more).attr('data-part', 'line-more').children(line.more),
        )
    }
    const all = ThreadBands.pick(views, views.length)
    const said = (views: ReadonlyArray<ThreadBandView>) => views.map(view => view.text)
    const turnWords = working === undefined ? [] : [working.clock === '' ? 'Working' : `Working for ${working.clock}`]
    const words = [...said(urgent), ...turnWords, ...said(all.facts.filter(view => view.state === 'live')), ...said(all.counts)]
    return (
      h.button
        .attr('type', 'button')
        .attr('id', id)
        .class(styles.line)
        .attr('data-part', 'thread-line')
        .attr('aria-expanded', open ? 'true' : 'false')
        .attr('aria-controls', controls)
        // The whole of it, whatever the width leaves out.
        .attr('aria-label', ['Status', ...words].join(', '))
        .on('click', ThreadLineMessage.Pressed())
        .on('keydown', ({ key }) => (key === 'Escape' && open ? ThreadLineMessage.Left() : undefined))
        .children(
          !asks && h.span.key('chevron').class(classes(iconMasks.chevron, styles.chevron)).attr('aria-hidden', 'true'),
          facts(2, styles.wide),
          facts(1, styles.narrow),
          h.span
            .key('counts')
            .class(styles.counts)
            .attr('data-part', 'line-counts')
            .children(
              ...all.counts.toReversed().map((view, index) =>
                h.span
                  .key(view.id)
                  .class(classes(styles.count, working !== undefined && index > 0 && styles.countWide))
                  .attr('data-band', view.id)
                  .children(view.text),
              ),
            ),
        )
    )
  },
})
