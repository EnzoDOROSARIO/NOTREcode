import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { visibleTick } from '@notrecode/web-plugin/visibility'
import { Clock, Effect, Schema, Stream } from 'effect'
import { type HostMetrics, hostMetrics } from '../contracts.ts'
import { HostFormat } from './format.ts'

/**
 * This machine in the status bar (owner round 35, r35-img7), as Stats and iStat Menus put it in the macOS menu bar: one
 * item per reading — CPU %, memory used and free disk — each a short label and the value, the account chips' 20 px line.
 * The thin meter beside the value is opt-in (`host-monitor.statusMeters`, owner 2026-12-07): the words carry the reading. A press opens the Host panel. Each item is offered hidden (`hiddenByDefault`): it reads
 * `host.metrics` every few seconds, which starts `ps`, `df` and `vm_stat` on the server, so a person adds it from the
 * status bar's items menu.
 */

const Metric = Schema.Literals(['cpu', 'memory', 'disk'])
type Metric = typeof Metric.Type

const Reading = Schema.Struct({
  /** What the label says first: `CPU`, `RAM`, `Disk`. */
  label: Schema.String,
  value: Schema.String,
  /** The meter's fill, 0–100: the share in use (the disk's: the share used, its value the free space). */
  fill: Schema.Number,
  /** The tooltip: the reading in full. */
  detail: Schema.String,
})
type Reading = typeof Reading.Type

const Message = UiSchema.TaggedEnum({
  Ticked: {},
  /** `meters`: the `host-monitor.statusMeters` setting, read with the metrics. */
  Loaded: { reading: Schema.NullOr(Reading), meters: Schema.Boolean },
  Pressed: {},
})

/** How often an item reads; the server shares one reading between calls closer than its own interval. */
const readEvery = '5 seconds'

/** A read the server has not answered by then ends, so the next tick can start another. */
const readWithin = '30 seconds'

/** The reading one metric shows, or null when its probe did not answer (the item then draws nothing). */
const readingOf = (metric: Metric, metrics: HostMetrics): Reading | null => {
  if (metric === 'cpu')
    return metrics.cpuPercent === null
      ? null
      : {
          label: 'CPU',
          value: HostFormat.percent(metrics.cpuPercent),
          fill: metrics.cpuPercent,
          detail: `CPU ${HostFormat.percent(metrics.cpuPercent)} of ${metrics.host.cores} cores${metrics.load === null ? '' : ` · load ${metrics.load.one.toFixed(2)}`}`,
        }
  if (metric === 'memory')
    return metrics.memory === null
      ? null
      : {
          label: 'RAM',
          value: HostFormat.bytes(metrics.memory.usedBytes),
          fill: metrics.memory.totalBytes === 0 ? 0 : (metrics.memory.usedBytes / metrics.memory.totalBytes) * 100,
          detail: `Memory ${HostFormat.bytes(metrics.memory.usedBytes)} used of ${HostFormat.bytes(metrics.memory.totalBytes)}`,
        }
  return metrics.disk === null
    ? null
    : {
        label: 'Disk',
        value: `${HostFormat.bytes(metrics.disk.availableBytes)} free`,
        fill: metrics.disk.totalBytes === 0 ? 0 : 100 - (metrics.disk.availableBytes / metrics.disk.totalBytes) * 100,
        detail: `Disk ${HostFormat.bytes(metrics.disk.availableBytes)} free of ${HostFormat.bytes(metrics.disk.totalBytes)} · ${metrics.disk.path}`,
      }
}

/**
 * The page's last reading, shared by its items: three items mounted together read once per tick rather than three
 * times. Module state on purpose: it is a cache of a server answer, not any item's model.
 */
let shared: { readonly at: number; readonly metrics: HostMetrics; readonly meters: boolean } | undefined

const metersKey = 'host-monitor.statusMeters'
const metersByDefault = false
const Configured = Schema.Struct({ settings: Schema.Array(Schema.Struct({ value: Schema.Json })) })

class ReadHost extends Command.Service<ReadHost>()('host-monitor-status/ReadHost', { args: { metric: Metric }, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ metric }) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const fresh = shared !== undefined && now - shared.at < 2_000 ? shared : undefined
          if (fresh !== undefined) return Message.Loaded({ reading: readingOf(metric, fresh.metrics), meters: fresh.meters })
          const [metrics, meters] = yield* Effect.all([
            client.invoke(hostMetrics, {}),
            // Read by id, so the item needs no dependency on the config plugin; a server without it keeps the default.
            client.invokeById('config.get', { key: metersKey }, { readOnly: true }).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Configured)),
              Effect.map(found => found.settings[0]?.value === true),
              Effect.orElseSucceed(() => metersByDefault),
            ),
          ])

          shared = { at: now, metrics, meters }
          return Message.Loaded({ reading: readingOf(metric, metrics), meters })
        }).pipe(
          Effect.timeout(readWithin),
          // A status bar reports no errors: a machine this page cannot read is an item that is not there.
          Effect.orElseSucceed(() => Message.Loaded({ reading: null, meters: metersByDefault })),
        )
    }),
  )
}

const styles = {
  // The account chips' segment: 20 px, a hover fill only, no box at rest.
  item: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    height: '20px',
    paddingInline: 0.5,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    lineHeight: 'none',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    phone: { height: 'auto', minHeight: '44px' },
    touch: { height: 'auto', minHeight: '44px' },
  }),
  label: css.class({ color: 'fg-subtle', fontWeight: 'medium' }),
  meter: css.class({
    position: 'relative',
    flex: 'none',
    width: '24px',
    height: '3px',
    borderRadius: 'full',
    backgroundColor: 'border-strong',
    overflow: 'hidden',
  }),
  fill: css.class({
    position: 'absolute',
    insetBlock: 0,
    left: 0,
    borderRadius: 'full',
    backgroundColor: 'fg-muted',
    '&[data-tone="high"]': { backgroundColor: 'warning-ink' },
    '&[data-tone="full"]': { backgroundColor: 'danger-ink' },
  }),
}

/** Amber past 80% in use, red past 95%: what Stats colours a busy reading. */
const toneOf = (fill: number) => (fill >= 95 ? 'full' : fill >= 80 ? 'high' : 'ok')

const HostStatusDef = Html.component({
  name: 'HostStatus',
  /** `inFlight`: a read runs, so a tick starts none (a busy server's slow answer is waited for, not cancelled). */
  model: Schema.Struct({ metric: Metric, reading: Schema.NullOr(Reading), meters: Schema.Boolean, inFlight: Schema.Boolean }),
  message: Message,
  events: IslandEvents,
})

const make = (metric: Metric) =>
  HostStatusDef.make({
    init: $ => $.set({ metric, reading: null, meters: metersByDefault, inFlight: true }).run(ReadHost.make({ metric })),
    update: {
      Ticked: $ => ($.model.inFlight ? $ : $.evolve({ inFlight: true }).run(ReadHost.make({ metric: $.model.metric }))),
      Loaded: ($, { reading, meters }) => $.evolve({ reading, meters, inFlight: false }),
      Pressed: $ => $.emit(IslandEvents.OpenPanel({ kind: 'host', params: {} })),
    },
    subscriptions: () => [Subscription.make('tick', visibleTick(readEvery).pipe(Stream.map(() => Message.Ticked())))],
    view: (h, model) => {
      const reading = model.reading
      if (reading === null) return h.span([])
      return h.button
        .attr('type', 'button')
        .attr('data-host-status', model.metric)
        .attr('aria-label', reading.detail)
        .attr('data-tip', reading.detail)
        .attr('data-tip-side', 'top')
        .class(styles.item)
        .on('click', Message.Pressed())
        .children(
          h.span.class(styles.label).children(reading.label),
          ...(model.meters
            ? [
                h.span
                  .class(styles.meter)
                  .attr('data-part', 'host-status-meter')
                  .attr('aria-hidden', 'true')
                  .children(
                    h.span
                      .class(styles.fill)
                      .attr('data-tone', toneOf(reading.fill))
                      .style({ width: `${Math.max(0, Math.min(100, reading.fill))}%` }),
                  ),
              ]
            : []),
          h.span.attr('data-part', 'host-status-value').children(reading.value),
        )
    },
  })

/** One status item per reading; each module (`./ui/status-cpu`…) draws one of them. */
export class HostStatus {
  static readonly module = (metric: Metric) =>
    ({ component: make(metric).pipe(Component.provide([ReadHost.layer], { local: true })), events: IslandEvents }) satisfies IslandModule
  /** The item before its read is provided: what a scene drives. */
  static readonly scene = make
  static readonly read = ReadHost
  static readonly message = Message
  static readonly readingOf = readingOf
  static readonly metersKey = metersKey
  static readonly metersByDefault = metersByDefault
}
