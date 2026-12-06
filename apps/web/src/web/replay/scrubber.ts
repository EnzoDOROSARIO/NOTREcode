import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button, Popover } from '@effect/ui-kit'
import { iconMasks } from '@maocode/web-plugin/icons'
import { SelectField } from '@maocode/web-plugin/select-field'
import { ReplayMarker } from '@maocode/threads/contracts'
import { Schema } from 'effect'
import { classes, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { Scrub, ScrubberEvents } from './scrub.ts'

/**
 * The one replay player (golden rule 15): a rail of markers with the playhead, idle bands and a zoom window, then the
 * controls — previous, play, next, where the playhead is, skip idle, zoom, speed and the filters. It owns no position:
 * the thread's Replay mode and the `.maoreplay` page hold the playhead and the play state, and this draws them and
 * reports what a person asked for, so a key, a palette row, WebMCP and a follower move it the same way.
 *
 * References: rrweb's player (skip inactive, drawn here as a band), YouTube's chapter ticks and 44 px phone rail,
 * Perfetto's zoom around a point and its Fit, NLE `,` / `.` stepping (docs/research/thread-replay-2026-12-06.md). On a
 * phone a thread replay's controls are one row: skip idle, zoom, speed, Who and File wait in a sheet behind one button, as
 * YouTube's mobile player keeps speed and captions behind its settings sheet.
 */

const replaySpeeds = [0.5, 1, 2, 4] as const
/** The pickers' "everyone" and "every file": a select draws no label for an empty value. */
const anyone = '*'
/** The rail's resolution: a native range over it gives drag, touch and arrow keys for free. */
const railSteps = 1000

export const ScrubberProps = Schema.Struct({
  /** The id scope of the panel that draws it (`''` on a page with one). */
  scope: Schema.String,
  markers: Schema.Array(ReplayMarker),
  /** The marker the playhead is on. */
  at: Schema.String,
  playing: Schema.Boolean,
  speed: Schema.Number,
  skipIdle: Schema.Boolean,
  zoom: Schema.Struct({ from: Schema.Number, to: Schema.Number }),
  filter: Schema.Struct({ actor: Schema.String, file: Schema.String }),
  /** The `.maoreplay` page's waypoints have no actors, files or wall clock: it draws neither filters nor skip idle. */
  timeline: Schema.Boolean,
  /** Following someone who replays: their name, and whether a local seek left their playhead. */
  follow: Schema.NullOr(Schema.Struct({ name: Schema.String, detached: Schema.Boolean })),
})
export type ScrubberProps = typeof ScrubberProps.Type

const ScrubberMessage = UiSchema.TaggedEnum({ Event: { event: ScrubberEvents }, OptionsToggled: {}, OptionsClosed: {} })

const kindTone = {
  turn: 'fg-muted',
  tool: 'accent',
  edit: 'success',
  model: 'fg',
  approval: 'warning',
} as const

const styles = {
  dock: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingBlock: 1,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    fontSize: 'sm',
  }),
  rail: css.class({ position: 'relative', height: '28px', phone: { height: '44px' }, touch: { height: '44px' } }),
  track: css.class({
    position: 'absolute',
    insetInline: 0,
    top: 'calc(50% - 2px)',
    height: '4px',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
  }),
  band: css.class({
    position: 'absolute',
    top: '20%',
    bottom: '20%',
    borderRadius: 'sm',
    backgroundColor: 'bg-hover',
    backgroundImage: 'repeating-linear-gradient(135deg, transparent 0 3px, var(--mao-color-border) 3px 4px)',
  }),
  tick: css.class({ position: 'absolute', top: '25%', bottom: '25%', width: '2px', transform: 'translateX(-1px)', borderRadius: 'sm', pointerEvents: 'none' }),
  span: css.class({ position: 'absolute', top: '42%', bottom: '42%', borderRadius: 'sm', opacity: 0.5, pointerEvents: 'none' }),
  dim: css.class({ opacity: 0.25 }),
  playhead: css.class({
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: '2px',
    transform: 'translateX(-1px)',
    backgroundColor: 'focus',
    pointerEvents: 'none',
  }),
  range: css.class({
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    margin: 0,
    opacity: 0,
    cursor: 'pointer',
    _focusVisible: { opacity: 0.001 },
  }),
  railFocus: css.class({ '&:has(input:focus-visible)': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', borderRadius: 'sm' } }),
  controls: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75 }),
  group: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.25 }),
  button: css.class({
    minWidth: '32px',
    height: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&:disabled': { opacity: 0.5, cursor: 'default' },
    '&[aria-pressed="true"]': { backgroundColor: 'bg-hover', borderColor: 'field-edge' },
  }),
  where: css.class({
    flex: '1 1 12rem',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'fg-muted',
    phone: { flexBasis: '100%', order: -1 },
  }),
  whereKind: css.class({ fontWeight: 600, color: 'fg' }),
  follow: css.class({ color: 'fg-muted', whiteSpace: 'nowrap' }),
  /** The row's own copy of the sheet's controls: wider than a phone, so a phone draws them in the sheet instead. */
  inline: css.class({ display: 'contents', phone: { display: 'none' } }),
  optionsButton: css.class({ display: 'none', phone: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center' } }),
  floating: css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible', outline: 'none' }),
  /** A vertical list, as YouTube's mobile settings sheet stacks its rows: one control per row, at the sheet's width. */
  sheet: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 0.75,
    width: 'min(320px, calc(100vw - 16px))',
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    fontSize: 'sm',
    outline: 'none',
  }),
}

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

const duration = (millis: number) => {
  const minutes = Math.round(millis / 60_000)
  if (minutes < 60) return `${String(minutes)}m`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${String(hours)}h ${String(minutes % 60)}m` : `${String(Math.floor(hours / 24))}d ${String(hours % 24)}h`
}

const kindLabel = {
  turn: 'Message',
  tool: 'Tool',
  edit: 'Edit',
  model: 'Model',
  approval: 'Approval',
} as const

/** What the playhead's marker says in one line: its kind, who, what, and when. */
const describeMarker = (marker: ReplayMarker, timeline: boolean): string => {
  const files = marker.files.length === 0 ? '' : ` ${marker.files.join(', ')}`
  const outcome = marker.failed ? ' · failed' : marker.endAt === null && marker.kind !== 'turn' && marker.kind !== 'model' ? ' · not finished' : ''
  return `${marker.label}${files}${outcome}${timeline ? ` · ${marker.actor} · ${clock(marker.at)}` : ''}`
}

const ScrubberDef = Html.component({
  name: 'Scrubber',
  props: ScrubberProps,
  model: Schema.Struct({ options: Schema.Boolean }),
  message: ScrubberMessage,
  events: ScrubberEvents,
})

export const Scrubber = ScrubberDef.make({
  init: $ => $.set({ options: false }),
  update: {
    Event: ($, { event }) => $.emit(event),
    OptionsToggled: $ => $.set({ options: !$.model.options }),
    OptionsClosed: $ => $.set({ options: false }),
  },
  view: (h, model) => {
    const props = h.props
    const id = (name: string) => (props.scope === '' ? name : `${props.scope}--${name}`)
    const emit = (event: typeof ScrubberEvents.Type) => ScrubberMessage.Event({ event })
    const rail = Scrub.rail({ markers: props.markers, skipIdle: props.skipIdle && props.timeline })
    const shows = Scrub.shows(props.filter)
    const index = props.markers.findIndex(marker => marker.id === props.at)
    const current = props.markers[index]
    const place = (fraction: number) => `${String(Scrub.within(props.zoom, fraction) * 100)}%`
    const onScreen = (fraction: number) => {
      const share = Scrub.within(props.zoom, fraction)
      return share >= -0.001 && share <= 1.001
    }
    const head = current === undefined ? 0 : rail.position(current.at)
    const previous = current === undefined ? undefined : Scrub.step({ markers: props.markers, at: current.id, by: -1, filter: props.filter })
    const next = current === undefined ? undefined : Scrub.step({ markers: props.markers, at: current.id, by: 1, filter: props.filter })
    const zoomed = props.zoom.from > 0 || props.zoom.to < 1
    const actors = Scrub.actors(props.markers)
    const files = Scrub.files(props.markers)
    /** Skip idle, zoom, speed and the filters, under ids from `at`: drawn in the row, and on a phone in the sheet. */
    const extras = (at: (name: string) => string) => [
      props.timeline
        ? Button(h, { props: { type: 'button' }, onPress: emit(ScrubberEvents.SkippedIdle({ on: !props.skipIdle })) })
            .attrs({ id: at('skip-idle'), 'aria-pressed': props.skipIdle ? 'true' : 'false' })
            .class(styles.button)
            .children('Skip idle')
        : null,
      !props.timeline
        ? null
        : h.span.class(styles.group).children(
            Button(h, {
              props: { type: 'button', disabled: !zoomed },
              onPress: emit(ScrubberEvents.Zoomed({ ...Scrub.zoom({ window: props.zoom, factor: 2, around: head }) })),
            })
              .attrs({ id: at('zoom-out'), 'aria-label': 'Zoom out' })
              .class(styles.button)
              .children('−'),
            Button(h, { props: { type: 'button', disabled: !zoomed }, onPress: emit(ScrubberEvents.Zoomed({ ...Scrub.fit })) })
              .attrs({ id: at('zoom-fit'), 'aria-label': 'Fit the whole replay' })
              .class(styles.button)
              .children('Fit'),
            Button(h, {
              props: { type: 'button' },
              onPress: emit(ScrubberEvents.Zoomed({ ...Scrub.zoom({ window: props.zoom, factor: 0.5, around: head }) })),
            })
              .attrs({ id: at('zoom-in'), 'aria-label': 'Zoom in' })
              .class(styles.button)
              .children('+'),
          ),
      SelectField(h, {
        key: at('speed'),
        props: {
          id: at('speed'),
          label: 'Speed',
          value: String(props.speed),
          options: replaySpeeds.map(speed => ({ value: String(speed), label: `${String(speed)}x` })),
        },
        onEmit: ({ value }) => emit(ScrubberEvents.Sped({ speed: Number(value) })),
      }),
      props.timeline && actors.length > 1
        ? SelectField(h, {
            key: at('actor'),
            props: {
              id: at('actor'),
              label: 'Who',
              value: props.filter.actor === '' ? anyone : props.filter.actor,
              options: [{ value: anyone, label: 'Everyone' }, ...actors.map(actor => ({ value: actor, label: actor }))],
            },
            onEmit: ({ value }) => emit(ScrubberEvents.Filtered({ actor: value === anyone ? '' : value, file: props.filter.file })),
          })
        : null,
      props.timeline && files.length > 0
        ? SelectField(h, {
            key: at('file'),
            props: {
              id: at('file'),
              label: 'File',
              value: props.filter.file === '' ? anyone : props.filter.file,
              options: [{ value: anyone, label: 'Every file' }, ...files.map(file => ({ value: file, label: file }))],
            },
            onEmit: ({ value }) => emit(ScrubberEvents.Filtered({ actor: props.filter.actor, file: value === anyone ? '' : value })),
          })
        : null,
    ]
    return h.div
      .attrs({ id: id('replay-dock'), role: 'group', 'aria-label': 'Replay' })
      .class(styles.dock)
      .children(
        h.div.class(classes(styles.rail, styles.railFocus)).children(
          h.div.class(styles.track),
          ...rail.bands
            .filter(band => onScreen(band.from) || onScreen(band.to))
            .map(band =>
              h.div
                .class(styles.band)
                .attr('data-replay-band', String(band.realMillis))
                .attr('data-tip', `${duration(band.realMillis)} with nothing happening`)
                .style({ left: place(band.from), width: `${String(((band.to - band.from) / (props.zoom.to - props.zoom.from)) * 100)}%` }),
            ),
          ...props.markers.flatMap(marker => {
            const at = rail.position(marker.at)
            const end = marker.endAt === null ? undefined : rail.position(marker.endAt)
            if (!onScreen(at) && (end === undefined || !onScreen(end))) return []
            const tone = marker.failed ? 'danger' : kindTone[marker.kind]
            const tick = h.div
              .class(classes(styles.tick, shows(marker) ? '' : styles.dim))
              .attr('data-replay-marker', marker.id)
              .attr('data-replay-kind', marker.kind)
              .style({ left: place(at), backgroundColor: `var(--mao-color-${tone})` })
            return end === undefined || end <= at
              ? [tick]
              : [
                  h.div.class(classes(styles.span, shows(marker) ? '' : styles.dim)).style({
                    left: place(at),
                    width: `${String(((end - at) / (props.zoom.to - props.zoom.from)) * 100)}%`,
                    backgroundColor: `var(--mao-color-${tone})`,
                  }),
                  tick,
                ]
          }),
          onScreen(head)
            ? h.div
                .attr('id', id('replay-playhead'))
                .class(styles.playhead)
                .style({ left: place(head) })
            : null,
          // A recording's waypoints have no clock: its range is one step per waypoint, a thread's is its time rail.
          h.input
            .attrs({
              type: 'range',
              id: id('replay-seek'),
              min: '0',
              max: String(props.timeline ? railSteps : Math.max(props.markers.length - 1, 0)),
              'aria-label': props.timeline ? 'Replay position' : 'Waypoint',
              'aria-valuetext':
                current === undefined
                  ? 'nothing to replay'
                  : props.timeline
                    ? `${String(index + 1)} of ${String(props.markers.length)}: ${describeMarker(current, true)}`
                    : `${String(index + 1)} of ${String(props.markers.length)}, ${current.label}`,
            })
            .class(styles.range)
            .value(props.timeline ? String(Math.round(clampShare(Scrub.within(props.zoom, head)) * railSteps)) : String(Math.max(index, 0)))
            .on('input', ({ value }) => {
              const picked = Number.parseInt(value, 10)
              const target = props.timeline
                ? Scrub.seek({ markers: props.markers, rail, fraction: Scrub.outside(props.zoom, picked / railSteps), filter: props.filter })
                : props.markers[picked]
              return target === undefined ? undefined : emit(ScrubberEvents.Sought({ at: target.id }))
            }),
        ),
        h.div.class(classes(styles.controls, phoneTargets)).children(
          h.span.class(styles.group).children(
            Button(h, { props: { type: 'button', disabled: previous === undefined }, onPress: emit(ScrubberEvents.Stepped({ by: -1 })) })
              .attrs({ id: id('replay-step-back'), 'aria-label': 'Previous event', 'data-tip': 'Previous event  ,' })
              .class(styles.button)
              .children('‹'),
            Button(h, {
              props: { type: 'button', disabled: !props.playing && next === undefined },
              onPress: emit(ScrubberEvents.Played({ playing: !props.playing })),
            })
              .attrs({ id: id('replay-play'), 'aria-pressed': props.playing ? 'true' : 'false', 'aria-label': props.playing ? 'Pause' : 'Play' })
              .class(styles.button)
              .children(props.playing ? 'Pause' : 'Play'),
            Button(h, { props: { type: 'button', disabled: next === undefined }, onPress: emit(ScrubberEvents.Stepped({ by: 1 })) })
              .attrs({ id: id('replay-step-forward'), 'aria-label': 'Next event', 'data-tip': 'Next event  .' })
              .class(styles.button)
              .children('›'),
          ),
          h.span
            .attrs({ id: id('replay-position'), 'aria-live': 'polite' })
            .class(styles.where)
            .children(
              current === undefined
                ? 'Nothing happened in this thread yet'
                : props.timeline
                  ? h.span.children(h.span.class(styles.whereKind).children(`${kindLabel[current.kind]} `), describeMarker(current, true))
                  : `${String(index + 1)}/${String(props.markers.length)} · ${current.label}`,
            ),
          ...(!props.timeline
            ? extras(name => id(`replay-${name}`))
            : [
                h.span.class(styles.inline).children(...extras(name => id(`replay-${name}`))),
                Button(h, { props: { type: 'button' }, onPress: ScrubberMessage.OptionsToggled() })
                  .attrs({
                    id: id('replay-options'),
                    'aria-label': 'Speed, zoom and filters',
                    'aria-haspopup': 'dialog',
                    'aria-expanded': model.options ? 'true' : 'false',
                    'aria-controls': id('replay-options-sheet'),
                    'aria-pressed': props.filter.actor !== '' || props.filter.file !== '' ? 'true' : 'false',
                  })
                  .class(classes(styles.button, styles.optionsButton))
                  .children(h.span.class(iconMasks.settings).attr('aria-hidden', 'true')),
                Popover(h, {
                  key: 'replay-options',
                  props: {
                    open: model.options,
                    id: id('replay-options-layer'),
                    triggerId: id('replay-options'),
                    anchor: id('replay-dock'),
                    side: 'top',
                    align: 'end',
                    sideOffset: 8,
                    collisionPadding: 8,
                  },
                  onEmit: { RequestedOpen: () => undefined, RequestedClose: () => ScrubberMessage.OptionsClosed(), Settled: () => undefined },
                  view: parts => {
                    const portal = parts.portal(h.dialog.class(styles.floating))
                    return h.span.children(
                      portal === undefined
                        ? null
                        : portal.children(
                            parts.positioner(h.div.class(styles.floating)).children(
                              parts
                                .popup(h.div)
                                .attrs({ id: id('replay-options-sheet'), 'aria-label': 'Speed, zoom and filters' })
                                .class(classes(styles.sheet, phoneTargets))
                                .children(...extras(name => id(`replay-options-${name}`))),
                            ),
                          ),
                    )
                  },
                }),
              ]),
          props.follow === null
            ? null
            : props.follow.detached
              ? Button(h, { props: { type: 'button' }, onPress: emit(ScrubberEvents.Rejoined()) })
                  .attrs({ id: id('replay-rejoin') })
                  .class(styles.button)
                  .children(`Rejoin ${props.follow.name}`)
              : h.span.attr('id', id('replay-following')).class(styles.follow).children(`Following ${props.follow.name}`),
          props.timeline
            ? Button(h, { props: { type: 'button' }, onPress: emit(ScrubberEvents.Closed()) })
                .attrs({ id: id('replay-close'), 'data-tip': 'Back to live  Esc' })
                .class(styles.button)
                .children('Back to live')
            : null,
        ),
      )
  },
})

const clampShare = (share: number) => Math.min(Math.max(share, 0), 1)
