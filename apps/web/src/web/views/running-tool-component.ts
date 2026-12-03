import { Command, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Clock, Duration, Effect, Schema, Stream } from 'effect'
import { css } from '../design/css.ts'

/**
 * DSH's running tool beside the composer's model (owner round 5, r5-img8): a spinner, the tool or command the turn runs
 * now, and how long it has run. Keyed by the call, so a new call starts its own clock; the clock is this component's,
 * read when it mounts and once a second after, so the thread view's update stays free of time.
 */

const RunningProps = Schema.Struct({ callId: Schema.String, label: Schema.String, detail: Schema.String })

const RunningMessage = UiSchema.TaggedEnum({ Started: { at: Schema.Number }, Ticked: { now: Schema.Number } })

/** When the chip first drew: the call's start as this page saw it. */
const ReadClock = Command.make('RunningToolClock', { args: {} }, () => Effect.map(Clock.currentTimeMillis, at => RunningMessage.Started({ at })))

const ticks = Stream.tick(Duration.seconds(1)).pipe(Stream.mapEffect(() => Effect.map(Clock.currentTimeMillis, now => RunningMessage.Ticked({ now }))))

/** `43s`, then `2m 05s`, then `1h 02m`: DSH's running clock. */
const elapsed = (millis: number) => {
  const seconds = Math.max(0, Math.floor(millis / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

const styles = {
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    maxWidth: '200px',
    height: '28px',
    paddingInline: 1,
    color: 'fg-muted',
    fontSize: 'sm',
    whiteSpace: 'nowrap',
    phone: { maxWidth: '120px' },
  }),
  spinner: css.class({
    flex: 'none',
    width: '12px',
    height: '12px',
    borderWidth: '1.5px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderTopColor: 'fg-muted',
    borderRadius: 'full',
    animation: 'spin 0.9s linear infinite',
    '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
  }),
  label: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', color: 'fg' }),
  time: css.class({ flex: 'none', fontVariantNumeric: 'tabular-nums' }),
}

const RunningDef = Html.component({
  name: 'RunningTool',
  props: RunningProps,
  model: Schema.Struct({ startedAt: Schema.Number, now: Schema.Number }),
  message: RunningMessage,
})

export const RunningTool = RunningDef.make({
  init: $ => $.set({ startedAt: 0, now: 0 }).run(ReadClock.make({})),
  subscriptions: () => [Subscription.make('clock', true, () => ticks)],
  update: {
    Started: ($, { at }) => $.set({ startedAt: at, now: at }),
    Ticked: ($, { now }) => $.evolve({ now }),
  },
  view: (h, model) =>
    h.span
      .class(styles.chip)
      .attr('data-running-tool', h.props.callId)
      .attr('role', 'status')
      .attr('data-tip', h.props.detail === '' ? h.props.label : h.props.detail)
      .attr('data-tip-side', 'top')
      .children(
        h.span.class(styles.spinner).attr('aria-hidden', 'true'),
        h.span.class(styles.label).children(h.props.label),
        h.span
          .class(styles.time)
          .attr('data-part', 'running-time')
          .children(model.startedAt === 0 ? '' : elapsed(model.now - model.startedAt)),
      ),
})
