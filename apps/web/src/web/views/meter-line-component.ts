import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { agentEvents, isAgentProgress } from '@maocode/agent-loop/contracts'
import { usageReport } from '@maocode/observability/contracts'
import { runsList } from '@maocode/runs/contracts'
import { threadsGet } from '@maocode/threads/contracts'
import { workspacesStatus } from '@maocode/workspace-jj/contracts'
import { Effect, Option, Schema, Stream } from 'effect'
import { classes, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { KernelClient } from '../kernel-client.ts'

/**
 * DSH's meter line under the composer card: where the thread runs (in the project, or its own workspace and how far
 * it is ahead of its base) and what it cost so far (turns, steps, tokens, cache hit, cost). Each figure is an
 * operation's answer: `threads.get`, `workspaces.status`, `runs.list` and `usage.report`, read when the thread opens and
 * after each finished turn. A figure no operation could read is left out, never drawn as a zero.
 */

const Location = Schema.Union([
  Schema.TaggedStruct('Project', { name: Schema.String }),
  Schema.TaggedStruct('Workspace', { name: Schema.String, base: Schema.String, ahead: Schema.Number }),
  Schema.TaggedStruct('Unknown', {}),
])

const Stats = Schema.Struct({
  turns: Schema.Number,
  steps: Schema.Number,
  tokens: Schema.Number,
  cacheHit: Schema.NullOr(Schema.Number),
  costMicros: Schema.Number,
})

const Meter = Schema.Struct({ location: Location, stats: Schema.NullOr(Stats) })
type Meter = typeof Meter.Type

const MeterLineProps = Schema.Struct({ threadId: Schema.String })

export const MeterLineMessage = UiSchema.TaggedEnum({
  Loaded: { meter: Meter },
  Refresh: {},
})

const MeterLineEvents = UiSchema.TaggedEnum({})

const basename = (path: string) =>
  path
    .split(/[\\/]/u)
    .filter(part => part !== '')
    .at(-1) ?? path

const location = (client: KernelClient['Service'], threadId: string) =>
  client.invoke(workspacesStatus, { thread: threadId }).pipe(
    Effect.map(status => {
      const ahead = status.revisions.filter(revision => !revision.empty).length
      return { _tag: 'Workspace' as const, name: status.workspace.name, base: status.workspace.base, ahead }
    }),
    // No workspace of its own: the thread works in its project folder, which `threads.get` names.
    Effect.catch(() =>
      client.invoke(threadsGet, { thread: threadId }).pipe(
        Effect.map(thread => (thread.project === null ? { _tag: 'Unknown' as const } : { _tag: 'Project' as const, name: basename(thread.project) })),
        Effect.orElseSucceed(() => ({ _tag: 'Unknown' as const })),
      ),
    ),
  )

const stats = (client: KernelClient['Service'], threadId: string) =>
  Effect.all([client.invoke(runsList, { threadId, limit: 1000 }), client.invoke(usageReport, { groupBy: 'thread', thread: threadId })]).pipe(
    Effect.map(([runs, report]) => {
      const usage = report.groups[0]
      const turns = runs.filter(run => run.kind === 'agent.turn').length
      if (usage === undefined) return Option.some({ turns, steps: 0, tokens: 0, cacheHit: null, costMicros: 0 })
      return Option.some({
        turns,
        steps: usage.calls,
        tokens: usage.inputTokens + usage.outputTokens,
        cacheHit: usage.inputTokens === 0 ? null : Math.round((usage.cachedTokens / usage.inputTokens) * 100),
        costMicros: usage.costMicros,
      })
    }),
    Effect.orElseSucceed(() => Option.none()),
  )

export class LoadMeter extends Command.Service<LoadMeter>()('meter-line/LoadMeter', {
  args: { threadId: Schema.String },
  success: MeterLineMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId }) =>
        Effect.all([location(client, threadId), stats(client, threadId)], { concurrency: 'unbounded' }).pipe(
          Effect.map(([where, figures]) => MeterLineMessage.Loaded({ meter: { location: where, stats: Option.getOrNull(figures) } })),
        )
    }),
  )
}

const finishedTurns = (threadId: string) =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, { threadId })))).pipe(
    Stream.filter(delivery => isAgentProgress(delivery) && delivery.event._tag === 'TurnFinished'),
    Stream.map(() => MeterLineMessage.Refresh()),
    Stream.catch(() => Stream.empty),
  )

/** "1.2K", "34M": DSH's compact counts. */
const compact = (count: number): string => {
  if (count < 1_000) return String(count)
  if (count < 1_000_000) return `${(count / 1_000).toFixed(count < 10_000 ? 1 : 0)}K`
  return `${(count / 1_000_000).toFixed(count < 10_000_000 ? 1 : 0)}M`
}

const dollars = (micros: number): string => {
  const value = micros / 1_000_000
  return value === 0 ? '$0' : value < 0.01 ? '<$0.01' : `≈$${value < 100 ? value.toFixed(2) : Math.round(value)}`
}

const plural = (count: number, word: string) => `${compact(count)} ${count === 1 ? word : `${word}s`}`

const styles = {
  line: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 2,
    minHeight: '28px',
    paddingTop: 0.5,
    paddingInline: 1,
    color: 'fg-subtle',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
  }),
  location: css.class({ minWidth: 0, phone: { display: 'none' } }),
  stats: css.class({ marginLeft: 'auto', minWidth: 0, textAlign: 'right' }),
}

const MeterLineDef = Html.component({
  name: 'MeterLine',
  props: MeterLineProps,
  model: Schema.NullOr(Meter),
  message: MeterLineMessage,
  events: MeterLineEvents,
})

export const MeterLineNoDeps = MeterLineDef.make({
  init: $ => $.set(null).run(LoadMeter.make({ threadId: $.props.threadId })),
  subscriptions: $ => [Subscription.make('turns', $.props.threadId, finishedTurns)],
  update: {
    Loaded: ($, { meter }) => $.set(meter),
    Refresh: $ => $.run(LoadMeter.make({ threadId: $.props.threadId })),
  },
  view: (h, meter) => {
    if (meter === null) return h.div.class(styles.line).attr('data-part', 'meter-line').attr('aria-busy', 'true')
    const where = meter.location
    const place =
      where._tag === 'Workspace'
        ? `Own workspace ${where.name} · ${where.ahead === 0 ? `on ${where.base}` : `${where.ahead} ahead of ${where.base}`}`
        : where._tag === 'Project'
          ? `In the project · ${where.name}`
          : ''
    const figures = meter.stats
    const readings =
      figures === null
        ? ''
        : [
            `${plural(figures.turns, 'turn')} · ${plural(figures.steps, 'step')}`,
            ...(figures.tokens === 0 ? [] : [`${compact(figures.tokens)} tok`]),
            ...(figures.cacheHit === null ? [] : [`Cache hit ${figures.cacheHit}%`]),
            ...(figures.costMicros === 0 ? [] : [dollars(figures.costMicros)]),
          ].join(' · ')
    return h.div
      .class(styles.line)
      .attr('data-part', 'meter-line')
      .children(
        place === '' ? false : h.span.class(classes(styles.location, truncate)).attr('data-part', 'meter-location').attr('title', place).children(place),
        readings === '' ? false : h.span.class(classes(styles.stats, truncate)).attr('data-part', 'meter-stats').attr('title', readings).children(readings),
      )
  },
})

/** The meter line on Effect UI: its reads go through the page's connection, provided by the panel at mount. */
export const MeterLine = MeterLineNoDeps.pipe(Component.provide(LoadMeter.layer))
