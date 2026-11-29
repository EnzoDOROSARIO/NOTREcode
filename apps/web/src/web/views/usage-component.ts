import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { agentEvents, isAgentProgress } from '@maocode/agent-loop/contracts'
import { UsageGroup, usageReport } from '@maocode/observability/contracts'
import { threadsList } from '@maocode/threads/contracts'
import { Clock, Effect, Schema, Stream } from 'effect'
import { inlineError, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { PageUrl, UsageChartBy, UsageRange } from '../url-state.ts'

/**
 * Settings › Usage as an Effect UI component: the first island in the Foldkit page (`effect-ui/island.ts`). It reads its
 * own data through kernel operations — one `usage.report` for the breakdown on screen, `threads.list` for the titles a
 * thread row names — so the shell hands it no props (`plans/30-effect-ui.md`, phase 1; `plans/work/usage-charts.md`).
 *
 * The charts are the report as bars: every row's cost is its share of the largest row, so the tallest bar is a fact
 * about the data, never a fixed axis. A report with nothing in it draws the first step and no chart.
 */
export const UsageMessage = UiSchema.TaggedEnum({
  TurnFinished: {},
  SucceededLoadUsage: {
    by: UsageChartBy,
    range: UsageRange,
    groups: Schema.Array(UsageGroup),
    titles: Schema.Record(Schema.String, Schema.String),
    /** The clock reading the read started at: the window is drawn from it, never from a `Date.now()` in the view. */
    now: Schema.Int,
  },
  FailedLoadUsage: { by: UsageChartBy, range: UsageRange, message: Schema.String },
  ChoseBreakdown: { by: UsageChartBy },
  ChoseRange: { range: UsageRange },
  /** The address bar moved (Back or Forward): the chart follows the window and breakdown it names now. */
  UrlState: { by: UsageChartBy, range: UsageRange },
  ClickedStartThread: {},
})

/** What the island tells the page: its empty chart's "Start a thread" opens a new-thread page. */
export const UsageEvents = UiSchema.TaggedEnum({ RequestedNewThread: {} })

/** The chart's window, from the reading it was drawn at: from inclusive, to exclusive. */
const windowOf = (range: UsageRange, now: number) => {
  const day = 86_400_000
  // A trailing window that ends now, not a calendar day: the chart says "last 7 days" and means the last 7 days.
  if (range === 'all') return {}
  return { from: now - (range === '24h' ? day : range === '7d' ? 7 * day : 30 * day) }
}

/**
 * The report for the breakdown on screen, and the thread titles a thread row needs: two reads, one message. Usage is
 * recorded by the models plugin, so a turn that finished is the signal to read it again.
 */
export class LoadUsage extends Command.Service<LoadUsage>()('usage/LoadUsage', {
  args: { by: UsageChartBy, range: UsageRange },
  success: UsageMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ by, range }) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const report = yield* client.invoke(usageReport, { groupBy: by, ...windowOf(range, now) })
          const titlesOfThreads = by === 'thread' ? yield* titles(client) : {}
          return UsageMessage.SucceededLoadUsage({ by, range, groups: report.groups, titles: titlesOfThreads, now })
        }).pipe(
          Effect.match({
            onSuccess: message => message,
            onFailure: error => UsageMessage.FailedLoadUsage({ by, range, message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Thread titles by id, so a thread row names the thread instead of printing its id. Empty when the read fails: a row can still show the id. */
const titles = (client: KernelClient['Service']): Effect.Effect<Readonly<Record<string, string>>> =>
  client.invoke(threadsList, { limit: 200 }).pipe(
    Effect.map(page => Object.fromEntries(page.threads.map(thread => [thread.id, thread.title]))),
    Effect.catch(() => Effect.succeed<Readonly<Record<string, string>>>({})),
  )

const styles = {
  head: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1 }),
  choose: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  /** A pressed breakdown: the accent underline is the selection, the same shape a tab uses. */
  chip: css.class({
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: 0,
    borderBottomWidth: '2px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'transparent',
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-pressed="true"]': { borderBottomColor: 'accent', color: 'fg' },
    phone: { minHeight: '44px', fontSize: 'base' },
  }),
  total: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 2, margin: 0 }),
  totalValue: css.class({ fontSize: 'xl', fontWeight: 'semibold', fontVariantNumeric: 'tabular-nums' }),
  totalLabel: css.class({ color: 'fg-muted', fontSize: 'sm' }),
  /** One row: the label, the bar, then the numbers. A phone stacks the numbers under the bar. */
  row: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 14rem) minmax(0, 1fr) auto',
    alignItems: 'center',
    columnGap: 1.5,
    rowGap: 0.5,
    paddingBlock: 0.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    phone: { gridTemplateColumns: 'minmax(0, 1fr) auto', rowGap: 0.5 },
  }),
  label: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'md' }),
  bar: css.class({ height: '8px', borderRadius: 'full', backgroundColor: 'bg-muted', overflow: 'hidden', phone: { gridColumn: '1 / -1', gridRow: 2 } }),
  fill: css.class({ height: '100%', backgroundColor: 'accent' }),
  numbers: css.class({ color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', textAlign: 'right' }),
  list: css.class({ margin: 0, padding: 0, listStyle: 'none' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs' }),
}

const cost = (micros: number): string => `$${(micros / 1_000_000).toFixed(micros < 10_000_000 ? 4 : 2)}`
const tokens = (count: number): string => (count < 1_000 ? String(count) : `${(count / 1_000).toFixed(count < 10_000 ? 1 : 0)}k`)

/** What the breakdown is called on screen, and how a `null` key reads: never a made-up name. */
const breakdowns = {
  provider: { label: 'Provider', none: 'No provider recorded' },
  account: { label: 'Account', none: 'No account (billed directly)' },
  model: { label: 'Model', none: 'Unknown model' },
  project: { label: 'Project', none: 'No project' },
  thread: { label: 'Thread', none: 'No thread' },
  participant: { label: 'Participant', none: 'Unknown participant' },
} as const satisfies Readonly<Record<UsageChartBy, { readonly label: string; readonly none: string }>>

const ranges: ReadonlyArray<{ readonly value: UsageRange; readonly label: string }> = [
  { value: '24h', label: '24 h' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All time' },
]

const costOf = (groups: ReadonlyArray<UsageGroup>): number => groups.reduce((total, group) => total + group.costMicros, 0)
const callsOf = (groups: ReadonlyArray<UsageGroup>): number => groups.reduce((total, group) => total + group.calls, 0)
const estimatedOf = (groups: ReadonlyArray<UsageGroup>): number => groups.reduce((total, group) => total + group.estimatedCalls, 0)

const UsageShape = Schema.Struct({
  by: UsageChartBy,
  range: UsageRange,
  groups: Schema.Array(UsageGroup),
  titles: Schema.Record(Schema.String, Schema.String),
  now: Schema.Int,
  /** True until the first read answers: an empty chart before that would be a claim nobody has made yet. */
  loading: Schema.Boolean,
  error: Schema.String,
})

/** The island's Model as a view helper reads it: the breakdown on screen, its window, and what the read answered. */
type UsageModel = typeof UsageShape.Type

const UsageDef = Html.component({ name: 'Usage', model: UsageShape, message: UsageMessage, events: UsageEvents })

/** A row's name: the title for a thread, the raw key otherwise, and the breakdown's own words for a `null` key. */
const nameOf = (model: UsageModel, by: UsageChartBy, key: string | null): string => {
  if (key === null) return breakdowns[by].none
  if (by === 'thread') return model.titles[key] ?? key
  return key
}

const breakdownPicker = UsageDef.fragment((h, model: UsageModel) =>
  h.div
    .attr('role', 'group')
    .attr('aria-label', 'Break the usage down by')
    .class(styles.choose)
    .children(
      // SAFETY: `breakdowns` is a `Record<UsageChartBy, …>`, so its own keys are exactly the breakdown ids.
      (Object.keys(breakdowns) as ReadonlyArray<UsageChartBy>).map(by =>
        Button(h, { props: { type: 'button' }, onPress: UsageMessage.ChoseBreakdown({ by }) })
          .key(by)
          .attr('id', `usage-by-${by}`)
          .attr('aria-pressed', by === model.by ? 'true' : 'false')
          .class(styles.chip)
          .children(breakdowns[by].label),
      ),
    ),
)

const rangePicker = UsageDef.fragment((h, model: UsageModel) =>
  h.div
    .attr('role', 'group')
    .attr('aria-label', 'Time range')
    .class(styles.choose)
    .children(
      ranges.map(range =>
        Button(h, { props: { type: 'button' }, onPress: UsageMessage.ChoseRange({ range: range.value }) })
          .key(range.value)
          .attr('id', `usage-range-${range.value}`)
          .attr('aria-pressed', range.value === model.range ? 'true' : 'false')
          .class(styles.chip)
          .children(range.label),
      ),
    ),
)

/**
 * What a bar measures. Cost is the honest default, but a free or unpriced provider records 0 for every call: with no
 * cost anywhere the bar would be empty for real work, so it falls back to tokens and the caption says which it drew.
 */
const measureOf = (groups: ReadonlyArray<UsageGroup>): 'cost' | 'tokens' => (groups.some(group => group.costMicros > 0) ? 'cost' : 'tokens')

const valueOf = (group: UsageGroup, measure: 'cost' | 'tokens'): number => (measure === 'cost' ? group.costMicros : group.inputTokens + group.outputTokens)

const measureLine = (measure: 'cost' | 'tokens'): string => (measure === 'cost' ? 'cost' : 'tokens, in cost order')

const chart = UsageDef.fragment((h, model: UsageModel) => {
  const measure = measureOf(model.groups)
  const largest = Math.max(0, ...model.groups.map(group => valueOf(group, measure)))
  return h.ul
    .attr('id', 'usage-chart')
    .attr('aria-label', `${breakdowns[model.by].label} breakdown, ${ranges.find(range => range.value === model.range)?.label ?? ''}`)
    .class(styles.list)
    .children(
      model.groups.map(group => {
        const name = nameOf(model, model.by, group.key)
        const share = largest === 0 ? 0 : Math.round((valueOf(group, measure) / largest) * 100)
        return h.li
          .key(group.key ?? 'none')
          .attr('data-part', 'usage-row')
          .attr('data-key', group.key ?? '')
          .class(styles.row)
          .children(
            h.span.class(styles.label).children(name),
            h.div
              .class(styles.bar)
              .attr('role', 'meter')
              .attr(
                'aria-label',
                measure === 'cost'
                  ? `${name}: ${cost(group.costMicros)} of ${cost(largest)} at the top`
                  : `${name}: ${tokens(valueOf(group, measure))} tokens of ${tokens(largest)} at the top`,
              )
              .attr('aria-valuenow', String(share))
              .attr('aria-valuemin', '0')
              .attr('aria-valuemax', '100')
              .children(
                h.div
                  .class(styles.fill)
                  .style({ width: `${share}%` })
                  .children(),
              ),
            h.span
              .class(styles.numbers)
              .children(
                `${tokenLine(group)} · ${group.estimatedCalls === 0 ? '' : '≈'}${cost(group.costMicros)}${group.estimatedCalls === 0 ? '' : ` · ${group.estimatedCalls} estimated`}`,
              ),
          )
      }),
    )
})

const tokenLine = (group: UsageGroup): string => `${group.calls} · ${tokens(group.inputTokens + group.outputTokens)} tok`

export const UsageNoDeps = UsageDef.make({
  init: $ => {
    const by = PageUrl.read().usageBy
    const range = PageUrl.read().usageRange
    return $.set({ by, range, groups: [], titles: {}, now: 0, loading: true, error: '' }).run(LoadUsage.make({ by, range }))
  },
  update: {
    TurnFinished: $ => $.run(LoadUsage.make({ by: $.model.by, range: $.model.range })),
    SucceededLoadUsage: ($, { by, range, groups, titles, now }) => $.evolve({ by, range, groups, titles, now, loading: false, error: '' }),
    FailedLoadUsage: ($, { by, range, message }) => $.evolve({ by, range, loading: false, error: message }),
    ChoseBreakdown: ($, { by }) => {
      PageUrl.write({ usageBy: by === PageUrl.initial.usageBy ? null : by }, 'push')
      return $.evolve({ by, loading: true, error: '' }).run(LoadUsage.make({ by, range: $.model.range }))
    },
    ChoseRange: ($, { range }) => {
      PageUrl.write({ usageRange: range === PageUrl.initial.usageRange ? null : range }, 'push')
      return $.evolve({ range, loading: true, error: '' }).run(LoadUsage.make({ by: $.model.by, range }))
    },
    UrlState: ($, { by, range }) =>
      by === $.model.by && range === $.model.range ? $ : $.evolve({ by, range, loading: true, error: '' }).run(LoadUsage.make({ by, range })),
    ClickedStartThread: $ => $.emit(UsageEvents.RequestedNewThread()),
  },
  subscriptions: () => [
    // The chart writes its window and breakdown to the URL, so Back and Forward are the same two choices again.
    Subscription.make(
      'usageUrl',
      typeof window === 'undefined'
        ? Stream.empty
        : Stream.fromEventListener<PopStateEvent>(window, 'popstate').pipe(
            Stream.map(() => UsageMessage.UrlState({ by: PageUrl.read().usageBy, range: PageUrl.read().usageRange })),
          ),
    ),
    Subscription.make(
      'turns',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, {})))).pipe(
        Stream.filter(delivery => isAgentProgress(delivery) && delivery.event._tag === 'TurnFinished'),
        Stream.map(() => UsageMessage.TurnFinished()),
        Stream.catch(error =>
          Stream.make(UsageMessage.FailedLoadUsage({ by: PageUrl.read().usageBy, range: PageUrl.read().usageRange, message: describeError(error) })),
        ),
      ),
    ),
  ],
  view: (h, model) => {
    const calls = callsOf(model.groups)
    const estimated = estimatedOf(model.groups)
    return h.section
      .attr('id', 'usage')
      .class(settingsPanel)
      .children(
        h.div.class(styles.head).children(
          h.p
            .attr('id', 'usage-total')
            .class(styles.total)
            .children(
              h.span.class(styles.totalValue).children(cost(costOf(model.groups))),
              // A real space, not only the flex gap: the line is read aloud and copied as text.
              h.span.class(styles.totalLabel).children(` ${calls} ${calls === 1 ? 'call' : 'calls'}${estimated === 0 ? '' : ` · ${estimated} estimated`}`),
            ),
          breakdownPicker(h, model),
        ),
        rangePicker(h, model),
        model.loading ? h.p.attr('id', 'usage-loading').attr('aria-busy', 'true').class(settingsNote).children('Reading usage…') : false,
        !model.loading && model.error !== '' ? h.p.attrs({ id: 'usage-error', role: 'alert' }).class(inlineError).children(model.error) : false,
        !model.loading && model.error === '' && model.groups.length > 0 ? chart(h, model) : false,
        !model.loading && model.error === '' && model.groups.length === 0
          ? h.div
              .attr('id', 'usage-empty')
              .class(styles.list)
              .children(
                h.p
                  .class(settingsNote)
                  .children(`No model call recorded per ${breakdowns[model.by].label.toLowerCase()} in this window yet. A model call records it.`),
                Button(h, { props: { type: 'button' }, onPress: UsageMessage.ClickedStartThread() })
                  .attr('id', 'usage-start-thread')
                  .class(buttonClasses.primarySm)
                  .children('Start a thread'),
              )
          : false,
        h.p
          .class(styles.note)
          .children(
            `Window: ${ranges.find(range => range.value === model.range)?.label ?? ''}${model.groups.length === 0 ? '' : ` · bars show ${measureLine(measureOf(model.groups))} · ${estimated === 0 ? 'every call reported its own numbers' : `${estimated} of them estimated`}`}`,
          ),
      )
  },
})

/** Usage on Effect UI: its Commands read through the page's connection, provided by the island at mount. */
export const Usage = UsageNoDeps.pipe(Component.provide(LoadUsage.layer))
