import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Duration, Effect, Schema, Stream } from 'effect'
import { copyText } from '../clipboard.ts'
import { classes, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { Timeline } from '../views/timeline-component.ts'
import { TimelineFacts, timelineChannels } from '../views/timeline-facts.ts'

/**
 * The replay player, an Effect UI root (`page.ts` mounts it once the archive is folded): a banner that says the page is
 * a replay, the controls an offline player needs, and the real timeline under them. Each waypoint is what the timeline
 * draws at one recorded input, so play, step and seek only move an index; the timeline reads the shown waypoint from
 * its panel channel, as a thread tab's does.
 *
 * The banner is not decoration: the timeline draws exactly as it does live, so a replay that did not announce itself
 * would be a screenshot nobody could tell from a session.
 */

/** How fast the player steps, slowest to fastest: one waypoint per tick, so a four-way speed is a quarter of the delay. */
const replaySpeeds = [0.5, 1, 2, 4] as const

/** The delay between two waypoints at 1x. */
const tickMillis = 800

/** The timeline's channel on this page: the replay draws one timeline and no layout. */
export const replayPanel = 'replay'

const Waypoint = Schema.Struct({
  /** The record the fold stopped at. */
  seq: Schema.Int,
  /** The Message that moved the view there (`Submitted`, `ReceivedEvents`), or `end` for the last boundary. */
  tag: Schema.String,
  facts: TimelineFacts,
})

const ReplayProps = Schema.Struct({
  /** What the person opened: the served path or the picked file's name. */
  name: Schema.String,
  /** The archive's own text, kept so `Copy` hands over exactly the bytes that were opened. */
  archive: Schema.String,
  waypoints: Schema.Array(Waypoint),
})
type ReplayProps = typeof ReplayProps.Type

const Model = Schema.Struct({
  index: Schema.Int,
  playing: Schema.Boolean,
  speed: Schema.Number,
  /** What the last `Copy` did, so the button reports it instead of silently doing nothing. */
  copied: Schema.Literals(['none', 'copied', 'failed']),
})

export const ReplayMessage = UiSchema.TaggedEnum({
  Played: {},
  Paused: {},
  Stepped: { by: Schema.Int },
  Sought: { index: Schema.Int },
  Sped: { speed: Schema.Number },
  Ticked: {},
  Shown: {},
  CopyAsked: {},
  Copied: {},
  CopyFailed: { reason: Schema.String },
})

/** Hands the timeline the rows of the waypoint the player moved to. */
export class ShowWaypoint extends Command.Service<ShowWaypoint>()('replay/ShowWaypoint', {
  args: { facts: TimelineFacts },
  success: ReplayMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ facts }: { readonly facts: TimelineFacts }) =>
      Effect.sync(() => {
        timelineChannels.of(replayPanel).publish(facts)
        return ReplayMessage.Shown()
      }),
    ),
  )
}

/**
 * `Copy`: the archive's own text on the clipboard, so it can be pasted into a bug report without finding the file again.
 * The text is the bytes that were opened, never a re-encoding. `clipboard.ts` owns the secure-context fallback, so the
 * button also works on a page opened over plain HTTP.
 */
export class CopyReplay extends Command.Service<CopyReplay>()('replay/Copy', {
  args: { archive: Schema.String },
  success: ReplayMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ archive }: { readonly archive: string }) =>
      copyText(archive).pipe(Effect.map(copied => (copied ? ReplayMessage.Copied() : ReplayMessage.CopyFailed({ reason: 'this browser refused the copy' })))),
    ),
  )
}

const styles = {
  page: css.class({ display: 'flex', flexDirection: 'column', minHeight: '100dvh', backgroundColor: 'bg' }),
  banner: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.75,
    paddingBlock: 0.75,
    paddingInline: 1.5,
    phone: { paddingInline: 1 },
    backgroundColor: 'warning-subtle',
    color: 'fg',
    fontSize: 'sm',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'warning',
  }),
  bannerTitle: css.class({ textTransform: 'uppercase', letterSpacing: 'open', fontSize: 'xs', fontWeight: 700 }),
  bannerDetail: css.class({ color: 'fg-muted', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  controls: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 0.75,
    paddingInline: 1.5,
    phone: { paddingInline: 1 },
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  button: css.class({
    paddingBlock: 0.25,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg',
    fontSize: 'sm',
    cursor: 'pointer',
  }),
  seek: css.class({ flex: 1, minWidth: '8rem', accentColor: 'accent', phone: { flexBasis: '100%' } }),
  frame: css.class({ color: 'fg-muted', fontFamily: 'mono', fontSize: 'sm', whiteSpace: 'nowrap' }),
  body: css.class({ flex: 1, display: 'flex', flexDirection: 'column', paddingInline: 1.5, phone: { paddingInline: 0 }, paddingBlock: 1, minHeight: 0 }),
}

const lastIndex = (props: ReplayProps) => props.waypoints.length - 1

const clamp = (props: ReplayProps, index: number) => Math.min(Math.max(index, 0), lastIndex(props))

const ReplayDef = Html.component({ name: 'ReplayPage', props: ReplayProps, model: Model, message: ReplayMessage })

export const ReplayPageNoDeps = ReplayDef.make({
  init: () => ({ index: 0, playing: false, speed: 1, copied: 'none' as const }),
  update: ($, message) => {
    const moveTo = (index: number, playing: boolean) => {
      const next = clamp($.props, index)
      const waypoint = $.props.waypoints[next]
      const moved = $.evolve({ index: next, playing })
      return next === $.model.index || waypoint === undefined ? moved : moved.run(ShowWaypoint.make({ facts: waypoint.facts }))
    }
    return ReplayMessage.match(message, {
      Played: () => $.evolve({ playing: true }),
      Paused: () => $.evolve({ playing: false }),
      Stepped: ({ by }) => moveTo($.model.index + by, false),
      Sought: ({ index }) => moveTo(index, false),
      Sped: ({ speed }) => $.evolve({ speed }),
      // A tick ends the recording where it ends: the last waypoint stops playing instead of waiting for another.
      Ticked: () => (!$.model.playing ? $.evolve({}) : $.model.index >= lastIndex($.props) ? $.evolve({ playing: false }) : moveTo($.model.index + 1, true)),
      Shown: () => $.evolve({}),
      CopyAsked: () => $.run(CopyReplay.make({ archive: $.props.archive })),
      Copied: () => $.evolve({ copied: 'copied' as const }),
      CopyFailed: () => $.evolve({ copied: 'failed' as const }),
    })
  },
  subscriptions: ({ model }) => [
    model.playing &&
      Subscription.make('tick', String(model.speed), speed =>
        Stream.tick(Duration.millis(Math.round(tickMillis / Number(speed)))).pipe(
          Stream.drop(1),
          Stream.map(() => ReplayMessage.Ticked()),
        ),
      ),
  ],
  view: (h, model) => {
    const total = h.props.waypoints.length
    const waypoint = h.props.waypoints[clamp(h.props, model.index)]
    const atEnd = model.index >= lastIndex(h.props)
    return h.div
      .attr('id', 'replay-page')
      .class(styles.page)
      .children(
        h.div
          .attrs({ id: 'replay-banner', role: 'status' })
          .class(styles.banner)
          .children(
            h.span.class(styles.bannerTitle).children('Replay'),
            h.span.class(styles.bannerDetail).children(`${h.props.name} · ${waypoint?.facts.threadId ?? ''} · offline, not live`),
          ),
        h.div
          .attr('id', 'replay-controls')
          .class(classes(styles.controls, phoneTargets))
          .children(
            // Nothing left to play at the recording's end: Play would be a control that does nothing.
            Button(h, {
              props: { type: 'button', disabled: !model.playing && atEnd },
              onPress: model.playing ? ReplayMessage.Paused() : ReplayMessage.Played(),
            })
              .attrs({ id: 'replay-play', 'aria-pressed': model.playing ? 'true' : 'false' })
              .class(styles.button)
              .children(model.playing ? 'Pause' : 'Play'),
            Button(h, { props: { type: 'button', disabled: model.index <= 0 }, onPress: ReplayMessage.Stepped({ by: -1 }) })
              .attr('id', 'replay-step-back')
              .class(styles.button)
              .children('Previous'),
            Button(h, { props: { type: 'button', disabled: atEnd }, onPress: ReplayMessage.Stepped({ by: 1 }) })
              .attr('id', 'replay-step-forward')
              .class(styles.button)
              .children('Next'),
            h.input
              .attrs({
                type: 'range',
                id: 'replay-seek',
                min: '0',
                max: String(Math.max(total - 1, 0)),
                'aria-label': 'Waypoint',
                'aria-valuetext': `${model.index + 1} of ${total}${waypoint === undefined ? '' : `, ${waypoint.tag}`}`,
              })
              .class(styles.seek)
              .value(String(model.index))
              .on('input', ({ value }) => ReplayMessage.Sought({ index: Number.parseInt(value, 10) })),
            h.select
              .attrs({ id: 'replay-speed', 'aria-label': 'Speed' })
              .class(styles.button)
              .on('input', ({ value }) => ReplayMessage.Sped({ speed: Number(value) }))
              .children(
                ...replaySpeeds.map(speed =>
                  h.option
                    .attr('value', String(speed))
                    .selected(speed === model.speed)
                    .children(`${speed}x`),
                ),
              ),
            h.span
              .attr('id', 'replay-position')
              .class(styles.frame)
              .children(`${model.index + 1}/${total}${waypoint === undefined ? '' : ` · ${waypoint.tag}`}`),
            Button(h, { props: { type: 'button' }, onPress: ReplayMessage.CopyAsked() })
              .attrs({ id: 'replay-copy', title: 'Copy this replay, to attach it to a bug report' })
              .class(styles.button)
              .children(model.copied === 'copied' ? 'Copied' : model.copied === 'failed' ? 'Copy failed' : 'Copy'),
          ),
        h.div
          .attr('id', 'replay-thread')
          .class(styles.body)
          .children(Timeline(h, { props: { panel: replayPanel } })),
      )
  },
})

export const ReplayPage = ReplayPageNoDeps.pipe(Component.provide([ShowWaypoint.layer, CopyReplay.layer]))
