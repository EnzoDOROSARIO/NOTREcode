import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { agentEvents, isAgentProgress } from '@maocode/agent-loop/contracts'
import { agentContext } from '@maocode/agent-loop/context'
import { agentMode, agentPlanApprove } from '@maocode/agent-loop/modes'
import { Effect, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { iconMasks } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { makePanelChannels } from '../effect-ui/panel-channel.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { headerId, ThreadHeaderFacts, threadHeaderChannels } from './thread-header-facts.ts'

/**
 * The thread's context as an Effect UI component (`agent.context`, `agent.mode`, `agent.plan.approve`), drawn twice per
 * tab: `header` is the window meter and its breakdown sheet; `composer` is plan mode above the composer, with the meter
 * beside it on a phone (the header is full there). The composer's part reads the context when the thread opens and
 * after every finished turn; each read reaches the other part through the thread's report channel, so a tab reads once.
 */

const Section = Schema.Struct({ section: Schema.String, tokens: Schema.Number, percent: Schema.Number, prefix: Schema.Boolean })

const Report = Schema.Struct({
  /** The highest message seq the prompt includes: of two answers that cross, the higher one is the newer. */
  through: Schema.Number,
  mode: Schema.Literals(['build', 'plan']),
  used: Schema.Number,
  size: Schema.Number,
  percent: Schema.Number,
  compactAt: Schema.Number,
  prefixTokens: Schema.Number,
  cache: Schema.NullOr(Schema.Struct({ calls: Schema.Number, hitPercent: Schema.Number })),
  sections: Schema.Array(Section),
  compaction: Schema.Struct({
    wouldRun: Schema.Boolean,
    pruneResults: Schema.Number,
    pruneTokens: Schema.Number,
    summarizeMessages: Schema.Number,
    summarizeTokens: Schema.Number,
  }),
})
export type Report = typeof Report.Type

/** The newest report of each thread, by thread id: what one part read, the other draws. */
const contextReports = makePanelChannels<Report | null>({ empty: null, same: (left, right) => left === right })

const Part = Schema.Literals(['header', 'composer'])

const ThreadContextProps = Schema.Struct({
  /** The layout's panel id: the channel the thread panel publishes this tab's header facts on. */
  panel: Schema.String,
  part: Part,
})

export const ThreadContextMessage = UiSchema.TaggedEnum({
  Received: { facts: ThreadHeaderFacts },
  Refresh: {},
  Loaded: { threadId: Schema.String, report: Report },
  Failed: { message: Schema.String },
  Toggled: {},
  Closed: {},
  Focused: {},
  SwitchedMode: { mode: Schema.Literals(['build', 'plan']) },
  ApprovedPlan: {},
  Approved: { runId: Schema.NullOr(Schema.String) },
})
type ThreadContextMessage = typeof ThreadContextMessage.Type

/** What plan mode tells the panel: approving the plan started the build turn, which the header follows. */
export const ThreadContextEvents = UiSchema.TaggedEnum({ StartedRun: { runId: Schema.String } })

const ThreadContextModel = Schema.Struct({
  facts: ThreadHeaderFacts,
  open: Schema.Boolean,
  report: Schema.NullOr(Report),
  busy: Schema.Boolean,
  error: Schema.String,
})
type ThreadContextModel = typeof ThreadContextModel.Type

const failed = (error: unknown) => Effect.succeed(ThreadContextMessage.Failed({ message: describeError(error) }))

const load = (client: KernelClient['Service'], threadId: string) =>
  client.invoke(agentContext, { threadId }).pipe(
    Effect.map((context): Report => ({
      through: context.through,
      mode: context.mode,
      used: context.window.used,
      size: context.window.size,
      percent: context.window.percent,
      compactAt: context.window.compactAt,
      prefixTokens: context.prefix.tokens,
      cache: context.cache === null ? null : { calls: context.cache.calls, hitPercent: context.cache.hitPercent },
      sections: context.breakdown.map(part => ({ section: part.section, tokens: part.tokens, percent: part.percent, prefix: part.prefix })),
      compaction: {
        wouldRun: context.compaction.wouldRun,
        pruneResults: context.compaction.prune.results,
        pruneTokens: context.compaction.prune.tokens,
        summarizeMessages: context.compaction.summarize.messages,
        summarizeTokens: context.compaction.summarize.tokens,
      },
    })),
    Effect.tap(report => Effect.sync(() => contextReports.of(threadId).publish(report))),
    Effect.map(report => ThreadContextMessage.Loaded({ threadId, report })),
    Effect.catch(failed),
  )

export class LoadContext extends Command.Service<LoadContext>()('thread-context/LoadContext', {
  args: { threadId: Schema.String },
  success: ThreadContextMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId }) => load(client, threadId)
    }),
  )
}

export class SetAgentMode extends Command.Service<SetAgentMode>()('thread-context/SetAgentMode', {
  args: { threadId: Schema.String, mode: Schema.Literals(['build', 'plan']) },
  success: ThreadContextMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId, mode }) => client.invoke(agentMode, { threadId, mode }).pipe(Effect.andThen(load(client, threadId)), Effect.catch(failed))
    }),
  )
}

export class ApprovePlan extends Command.Service<ApprovePlan>()('thread-context/ApprovePlan', {
  args: { threadId: Schema.String },
  success: ThreadContextMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId }) =>
        client.invoke(agentPlanApprove, { threadId }).pipe(
          Effect.map(approved => ThreadContextMessage.Approved({ runId: approved.runId })),
          Effect.catch(failed),
        )
    }),
  )
}

/** Each part's meter: Escape and Close give focus back to the one that opened the sheet. */
const MeterButton = Html.ref('ContextMeter', 'button')

const finishedTurns = (threadId: string) =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, { threadId })))).pipe(
    Stream.filter(delivery => isAgentProgress(delivery) && delivery.event._tag === 'TurnFinished'),
    Stream.map(() => ThreadContextMessage.Refresh()),
    Stream.catch(() => Stream.empty),
  )

const reportsOf = (threadId: string) =>
  contextReports.of(threadId).changes.pipe(
    Stream.filter(report => report !== null),
    Stream.map(report => ThreadContextMessage.Loaded({ threadId, report })),
  )

const levelOf = (percent: number, compactAt: number, size: number) =>
  percent >= (compactAt / size) * 100 ? 'full' : percent >= (compactAt / size) * 60 ? 'high' : 'low'

const tokens = (count: number) => (count < 1_000 ? String(count) : `${(count / 1_000).toFixed(count < 10_000 ? 1 : 0)}k`)

const compactionLine = (report: Report) => {
  const parts = [
    ...(report.compaction.pruneResults > 0 ? [`prune ${report.compaction.pruneResults} old tool results (~${tokens(report.compaction.pruneTokens)})`] : []),
    ...(report.compaction.summarizeMessages > 0
      ? [`summarize ${report.compaction.summarizeMessages} messages (~${tokens(report.compaction.summarizeTokens)})`]
      : []),
  ]
  const when = report.compaction.wouldRun ? 'Compaction runs before the next call' : `Compaction at ${tokens(report.compactAt)}`
  return parts.length === 0 ? `${when}; nothing to drop yet.` : `${when}: would ${parts.join(', then ')}.`
}

// An instrument readout, not a pill: a small ring filled to the share of the window, and the figure beside it.
const meterChip = css.class({
  flex: 'none',
  alignItems: 'center',
  gap: 0.75,
  height: '28px',
  paddingInline: 0.75,
  borderWidth: 0,
  borderRadius: 'sm',
  backgroundColor: 'transparent',
  color: 'fg-muted',
  fontFamily: 'mono',
  fontSize: '2xs',
  fontVariantNumeric: 'tabular-nums',
  cursor: 'pointer',
  _hover: { backgroundColor: 'bg-hover', color: 'fg' },
  '&[aria-expanded="true"]': { backgroundColor: 'bg-active', color: 'fg' },
  '&[data-level="high"]': { color: 'warning-ink' },
  '&[data-level="full"]': { color: 'danger-ink' },
  phone: { height: '44px', paddingInline: 1 },
})

/** The share of the window as a ring: a conic fill to `--context-fill`, hollowed by a radial mask. */
const ringBase = {
  flex: 'none',
  width: '14px',
  height: '14px',
  borderRadius: 'round',
  maskImage: 'radial-gradient(circle, transparent 4px, black 4.5px)',
} as const

const rings = {
  low: css.class(ringBase, { backgroundImage: 'conic-gradient(var(--mao-color-accent) var(--context-fill), var(--mao-color-border-strong) 0)' }),
  high: css.class(ringBase, { backgroundImage: 'conic-gradient(var(--mao-color-warning) var(--context-fill), var(--mao-color-border-strong) 0)' }),
  full: css.class(ringBase, { backgroundImage: 'conic-gradient(var(--mao-color-danger) var(--context-fill), var(--mao-color-border-strong) 0)' }),
}

const styles = {
  headerPart: css.class({ display: 'contents' }),
  wideOnly: css.class({ display: 'inline-flex', phone: { display: 'none' } }),
  phoneOnly: css.class({ display: 'none', phone: { display: 'inline-flex' } }),
  panel: css.class({
    position: 'fixed',
    top: '56px',
    right: '16px',
    zIndex: 20,
    display: 'grid',
    gap: 1,
    width: '320px',
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
    phone: { $raw: { right: '8px', left: '8px' }, width: 'auto' },
  }),
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }),
  heading: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium' }),
  summary: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  meter: css.class({ height: '6px', borderRadius: 'full', backgroundColor: 'bg-muted', overflow: 'hidden' }),
  fill: css.class({
    height: '100%',
    backgroundColor: 'accent',
    '&[data-level="high"]': { backgroundColor: 'warning' },
    '&[data-level="full"]': { backgroundColor: 'danger' },
  }),
  sections: css.class({ display: 'grid', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  section: css.class({
    display: 'grid',
    gridTemplateColumns: '88px minmax(0, 1fr) 72px',
    alignItems: 'center',
    gap: 1,
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
  }),
  name: css.class({ color: 'fg' }),
  tokens: css.class({ color: 'fg-muted', textAlign: 'right' }),
  bar: css.class({ height: '4px', borderRadius: 'full', backgroundColor: 'bg-muted', overflow: 'hidden' }),
  barFill: css.class({ height: '100%', backgroundColor: 'fg-muted', '&[data-prefix="true"]': { backgroundColor: 'accent' } }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs' }),
  modeBar: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    paddingBottom: 0.5,
    '&[data-mode="plan"]': { color: 'fg' },
  }),
  toggle: css.class({ gap: 0.5 }),
}

const ThreadContextDef = Html.component({
  name: 'ThreadContext',
  props: ThreadContextProps,
  model: ThreadContextModel,
  message: ThreadContextMessage,
  events: ThreadContextEvents,
})

type View = Html.H<ThreadContextMessage>

const sheet = (h: View, model: ThreadContextModel, report: Report) => {
  const id = (base: string) => headerId(model.facts, base)
  const level = levelOf(report.percent, report.compactAt, report.size)
  return h.div
    .attr('id', id('context-sheet'))
    .class(classes(styles.panel, phoneTargets))
    .attr('role', 'dialog')
    .attr('aria-label', 'Context window')
    .on('keydown', ({ key }) => (key === 'Escape' ? ThreadContextMessage.Closed() : undefined), { preventDefault: true })
    .children(
      h.div.class(styles.head).children(
        h.h2.class(styles.heading).children(`Context · ${report.mode} mode`),
        Button(h, { props: { type: 'button' }, onPress: ThreadContextMessage.Closed() })
          .attr('id', id('context-close'))
          .attr('aria-label', 'Close')
          .class(buttonClasses.iconSm)
          .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
      ),
      h.p
        .attr('id', id('context-window'))
        .class(styles.summary)
        .children(`${tokens(report.used)} of ${tokens(report.size)} tokens · ${report.percent}%`),
      h.div.class(styles.meter).children(
        h.div
          .class(styles.fill)
          .attr('data-level', level)
          .style({ width: `${Math.min(100, report.percent)}%` }),
      ),
      h.ul
        .attr('id', id('context-sections'))
        .class(styles.sections)
        .attr('aria-label', 'Where the tokens go')
        .children(
          ...report.sections.map(part =>
            h.li
              .key(part.section)
              .class(styles.section)
              .attr('data-section', part.section)
              .children(
                h.span.class(styles.name).children(part.section),
                h.div.class(styles.bar).children(
                  h.div
                    .class(styles.barFill)
                    .attr('data-prefix', part.prefix ? 'true' : 'false')
                    .style({ width: `${report.used === 0 ? 0 : Math.min(100, (part.tokens / report.used) * 100)}%` }),
                ),
                h.span.class(styles.tokens).children(tokens(part.tokens)),
              ),
          ),
        ),
      h.p
        .attr('id', id('context-cache'))
        .class(styles.note)
        .children(
          report.cache === null
            ? `Frozen prefix ${tokens(report.prefixTokens)} tokens; no calls recorded yet.`
            : `Frozen prefix ${tokens(report.prefixTokens)} tokens · cache hit ${report.cache.hitPercent}% over ${report.cache.calls} ${report.cache.calls === 1 ? 'call' : 'calls'}.`,
        ),
      h.p.attr('id', id('context-compaction')).class(styles.note).children(compactionLine(report)),
      model.error === '' ? false : h.p.class(inlineError).attr('role', 'alert').children(model.error),
    )
}

/** The window meter: in the header on a wide screen, beside Plan above the composer on a phone. */
const meter = (h: View, model: ThreadContextModel, place: 'header' | 'bar') => {
  const id = (base: string) => headerId(model.facts, base)
  const report = model.report
  const level = report === null ? 'low' : levelOf(report.percent, report.compactAt, report.size)
  return h.button
    .ref(MeterButton)
    .attr('id', id(place === 'header' ? 'context-meter' : 'context-meter-bar'))
    .class(classes(meterChip, place === 'header' ? styles.wideOnly : styles.phoneOnly))
    .attr('type', 'button')
    .attr('data-level', level)
    .attr('aria-label', 'Context window')
    .attr('aria-expanded', model.open ? 'true' : 'false')
    .attr('aria-haspopup', 'dialog')
    .attr('aria-controls', id('context-sheet'))
    .attr('title', report === null ? 'Context window' : `${report.used} of ${report.size} tokens`)
    .on('click', ThreadContextMessage.Toggled())
    .children(
      h.span
        .class(rings[level])
        .style({ '--context-fill': `${Math.min(100, Math.max(report?.percent ?? 0, 1))}%` })
        .attr('aria-hidden', 'true'),
      report === null ? '…' : `${report.percent}%`,
    )
}

const loadFor = (threadId: string) => (threadId === '' ? [] : [LoadContext.make({ threadId })])

export const ThreadContextNoDeps = ThreadContextDef.make({
  init: $ => {
    const facts = threadHeaderChannels.of($.props.panel).current()
    const started = $.set({ facts, open: false, report: facts.threadId === '' ? null : contextReports.of(facts.threadId).current(), busy: false, error: '' })
    return $.props.part === 'composer' ? started.run(...loadFor(facts.threadId)) : started
  },
  subscriptions: $ => {
    const threadId = $.model.facts.threadId
    return [
      Subscription.make('facts', threadHeaderChannels.of($.props.panel).changes.pipe(Stream.map(facts => ThreadContextMessage.Received({ facts })))),
      threadId === '' ? false : Subscription.make('reports', threadId, reportsOf),
      threadId === '' || $.props.part === 'header' ? false : Subscription.make('turns', threadId, finishedTurns),
    ]
  },
  update: {
    Received: ($, { facts }) => {
      if (facts.threadId === $.model.facts.threadId) return $.evolve({ facts })
      const next = $.set({ facts, open: false, report: facts.threadId === '' ? null : contextReports.of(facts.threadId).current(), busy: false, error: '' })
      return $.props.part === 'composer' ? next.run(...loadFor(facts.threadId)) : next
    },
    Refresh: $ => $.run(...loadFor($.model.facts.threadId)),
    // Loads cross (thread opened, turn finished, sheet opened): an older prompt never replaces a newer one.
    Loaded: ($, { threadId, report }) =>
      threadId !== $.model.facts.threadId
        ? $
        : $.evolve({ report: $.model.report !== null && $.model.report.through > report.through ? $.model.report : report, busy: false, error: '' }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    Toggled: $ => ($.model.open ? $.evolve({ open: false }) : $.evolve({ open: true }).run(...loadFor($.model.facts.threadId))),
    Closed: $ => $.evolve({ open: false }).run(HtmlCommand.focus(MeterButton, () => ThreadContextMessage.Focused())),
    Focused: $ => $,
    SwitchedMode: ($, { mode }) =>
      $.model.busy || $.model.facts.threadId === ''
        ? $
        : $.evolve({ busy: true, error: '' }).run(SetAgentMode.make({ threadId: $.model.facts.threadId, mode })),
    ApprovedPlan: $ =>
      $.model.busy || $.model.facts.threadId === '' ? $ : $.evolve({ busy: true, error: '' }).run(ApprovePlan.make({ threadId: $.model.facts.threadId })),
    Approved: ($, { runId }) => {
      const next = $.evolve({ busy: false, report: $.model.report === null ? null : { ...$.model.report, mode: 'build' } }).run(
        ...loadFor($.model.facts.threadId),
      )
      return runId === null ? next : next.emit(ThreadContextEvents.StartedRun({ runId }))
    },
  },
  view: (h, model) => {
    if (model.facts.threadId === '') return h.span
    const report = model.report
    if (h.props.part === 'header')
      return h.span.class(styles.headerPart).children(meter(h, model, 'header'), model.open && report !== null ? sheet(h, model, report) : false)
    const id = (base: string) => headerId(model.facts, base)
    const planning = report?.mode === 'plan'
    return h.div
      .attr('id', id('mode-bar'))
      .class(classes(styles.modeBar, phoneTargets))
      .attr('data-mode', planning ? 'plan' : 'build')
      .children(
        meter(h, model, 'bar'),
        Button(h, {
          props: { type: 'button', disabled: model.busy || report === null },
          onPress: ThreadContextMessage.SwitchedMode({ mode: planning ? 'build' : 'plan' }),
        })
          .attr('id', id('plan-toggle'))
          .attr('aria-pressed', planning ? 'true' : 'false')
          .attr('title', planning ? 'Leave plan mode' : 'Plan mode: read-only')
          .class(classes(buttonClasses.ghostSm, styles.toggle))
          .children(h.span.class(iconMasks.plan).attr('aria-hidden', 'true'), 'Plan'),
        planning
          ? Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ThreadContextMessage.ApprovedPlan() })
              .attr('id', id('plan-approve'))
              .class(buttonClasses.primarySm)
              .children('Approve plan')
          : false,
        model.error === '' || model.open ? false : h.span.attr('id', id('mode-error')).class(inlineError).attr('role', 'alert').children(model.error),
        // One sheet per part, fixed under the header's right edge, so it opens the same from either meter.
        model.open && report !== null ? sheet(h, model, report) : false,
      )
  },
})

/** The context on Effect UI: its Commands read through the page's connection, provided by the island at mount. */
export const ThreadContext = ThreadContextNoDeps.pipe(
  Component.provide(LoadContext.layer),
  Component.provide(SetAgentMode.layer),
  Component.provide(ApprovePlan.layer),
)
