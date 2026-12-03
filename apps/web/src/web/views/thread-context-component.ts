import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Button, Menu, MenuTrigger } from '@effect/ui-kit'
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
 * tab in the composer's control row: `meter` is the context ring beside Send and its popover (DSH's composer meter: the
 * share used, the window, where the tokens go, when compaction runs); `plus` is DSH's `+` menu at the row's start (Attach
 * files, Plan mode); `plan` is drawn only while the thread plans: the Plan chip that leaves it, and Approve. The meter reads the context when the thread opens and after every finished turn; each read reaches the
 * plan part through the thread's report channel, so a tab reads once.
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
type Report = typeof Report.Type

/** The newest report of each thread, by thread id: what one part read, the other draws. */
const contextReports = makePanelChannels<Report | null>({ empty: null, same: (left, right) => left === right })

const Part = Schema.Literals(['meter', 'plan', 'plus'])

const ThreadContextProps = Schema.Struct({
  /** The layout's panel id: the channel the thread panel publishes this tab's header facts on. */
  panel: Schema.String,
  part: Part,
})

const ThreadContextMessage = UiSchema.TaggedEnum({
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
  /** DSH's `+` menu opened or closed, and the entry picked in it. */
  ToggledPlus: { open: Schema.Boolean },
  PickedPlus: { value: Schema.String },
})
type ThreadContextMessage = typeof ThreadContextMessage.Type

/** What plan mode tells the panel: approving the plan started the build turn, which the header follows. */
const ThreadContextEvents = UiSchema.TaggedEnum({
  StartedRun: { runId: Schema.String },
  /** The `+` menu's Attach files: the thread view opens the file picker (`page.composer.pickfiles`). */
  AttachFiles: {},
})

const ThreadContextModel = Schema.Struct({
  facts: ThreadHeaderFacts,
  open: Schema.Boolean,
  report: Schema.NullOr(Report),
  busy: Schema.Boolean,
  error: Schema.String,
  plusOpen: Schema.Boolean,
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

class LoadContext extends Command.Service<LoadContext>()('thread-context/LoadContext', {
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

class SetAgentMode extends Command.Service<SetAgentMode>()('thread-context/SetAgentMode', {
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

class ApprovePlan extends Command.Service<ApprovePlan>()('thread-context/ApprovePlan', {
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

const tokens = (count: number) =>
  count < 1_000
    ? String(count)
    : count < 1_000_000
      ? `${(count / 1_000).toFixed(count < 10_000 ? 1 : 0)}K`
      : `${(count / 1_000_000).toFixed(count < 10_000_000 ? 1 : 0).replace(/\.0$/u, '')}M`

const compactionLine = (report: Report) => {
  const share = report.size === 0 ? 0 : Math.round((report.compactAt / report.size) * 100)
  const parts = [
    ...(report.compaction.pruneResults > 0 ? [`prune ${report.compaction.pruneResults} old tool results (~${tokens(report.compaction.pruneTokens)})`] : []),
    ...(report.compaction.summarizeMessages > 0
      ? [`summarize ${report.compaction.summarizeMessages} messages (~${tokens(report.compaction.summarizeTokens)})`]
      : []),
  ]
  const when = `Automatic compaction at ~${tokens(report.compactAt)} of ${tokens(report.size)} (${share}%)`
  return parts.length === 0 ? `${when}; nothing to drop yet.` : `${when}: would ${parts.join(', then ')}.`
}

// DSH's ring beside Send: a 14 px ring filled to the share of the window in a square, quiet button.
const meterButton = css.class({
  display: 'inline-flex',
  flex: 'none',
  alignItems: 'center',
  justifyContent: 'center',
  width: '32px',
  height: '32px',
  padding: 0,
  borderWidth: 0,
  borderRadius: 'md',
  backgroundColor: 'transparent',
  color: 'fg-muted',
  cursor: 'pointer',
  _hover: { backgroundColor: 'bg-hover', color: 'fg' },
  '&[aria-expanded="true"]': { backgroundColor: 'bg-active', color: 'fg' },
  phone: { width: '44px', height: '44px' },
})

/** The share of the window as a ring: a conic fill to `--context-fill`, hollowed by a radial mask. */
const ringBase = {
  flex: 'none',
  width: '16px',
  height: '16px',
  borderRadius: 'round',
  maskImage: 'radial-gradient(circle, transparent 5px, black 5.5px)',
} as const

const rings = {
  low: css.class(ringBase, { backgroundImage: 'conic-gradient(var(--mao-color-fg-muted) var(--context-fill), var(--mao-color-border-strong) 0)' }),
  high: css.class(ringBase, { backgroundImage: 'conic-gradient(var(--mao-color-warning) var(--context-fill), var(--mao-color-border-strong) 0)' }),
  full: css.class(ringBase, { backgroundImage: 'conic-gradient(var(--mao-color-danger) var(--context-fill), var(--mao-color-border-strong) 0)' }),
}

/** The popover's three groups, in DSH's words: what the agent is told, what it can call, what was said. */
const groups: ReadonlyArray<{ readonly id: 'system' | 'tools' | 'messages'; readonly label: string; readonly sections: ReadonlyArray<string> }> = [
  { id: 'system', label: 'System prompt', sections: ['system', 'instructions', 'memory', 'mode'] },
  { id: 'tools', label: 'Tool definitions', sections: ['tools'] },
  { id: 'messages', label: 'Messages', sections: ['threads', 'history', 'attachments'] },
]

const swatchBase = { flex: 'none', width: '10px', height: '10px', borderRadius: 'xs' } as const

const swatches = {
  system: css.class(swatchBase, { backgroundColor: 'fg-subtle' }),
  tools: css.class(swatchBase, { backgroundColor: 'fg-muted' }),
  messages: css.class(swatchBase, { backgroundColor: 'accent' }),
}

const styles = {
  part: css.class({ display: 'contents' }),
  anchor: css.class({ position: 'relative', display: 'inline-flex' }),
  // DSH's round `+`: 32 px, quiet until hovered.
  plus: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '32px',
    height: '32px',
    padding: 0,
    border: 0,
    borderRadius: 'full',
    backgroundColor: 'bg-hover',
    color: 'fg',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-active' },
    '&[data-popup-open]': { backgroundColor: 'bg-active' },
    phone: { width: '44px', height: '44px' },
    touch: { width: '44px', height: '44px' },
  }),
  menuPositioner: css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible' }),
  menuPopup: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 'px',
    minWidth: '220px',
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    outline: 'none',
  }),
  menuEntry: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    minHeight: '34px',
    paddingInline: 1.25,
    borderRadius: 'md',
    fontSize: 'md',
    cursor: 'pointer',
    userSelect: 'none',
    outline: 'none',
    '&[data-highlighted]': { backgroundColor: 'bg-hover' },
    '&[data-disabled]': { color: 'fg-subtle', cursor: 'default' },
    phone: { minHeight: '44px' },
  }),
  menuLabel: css.class({ flex: 1, minWidth: 0 }),
  menuHint: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  // While planning: a quiet accent chip in the row, its × leaving plan mode.
  planChip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    height: '28px',
    paddingLeft: 1,
    borderRadius: 'full',
    backgroundColor: 'accent-subtle',
    color: 'accent-ink',
    fontSize: 'sm',
  }),
  chipClose: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    padding: 0,
    border: 0,
    borderRadius: 'full',
    backgroundColor: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    _hover: { backgroundColor: 'accent-subtle' },
  }),
  approve: css.class({ gap: 0.5 }),
  dismiss: css.class({ position: 'fixed', inset: 0, zIndex: 19 }),
  popover: css.class({
    position: 'absolute',
    right: 0,
    bottom: 'calc(100% + 8px)',
    zIndex: 20,
    display: 'grid',
    gap: 1.5,
    width: '300px',
    padding: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    fontSize: 'sm',
    phone: { position: 'fixed', right: '8px', left: '8px', bottom: '96px', width: 'auto' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, margin: 0 }),
  share: css.class({ color: 'fg-muted', fontVariantNumeric: 'tabular-nums', '& > strong': { color: 'fg', fontWeight: 'medium' } }),
  window: css.class({ color: 'fg', fontWeight: 'medium', fontVariantNumeric: 'tabular-nums' }),
  bar: css.class({ display: 'flex', gap: 0.25, height: '6px', borderRadius: 'full', backgroundColor: 'bg-muted', overflow: 'hidden' }),
  barPart: css.class({
    height: '100%',
    '&[data-group="system"]': { backgroundColor: 'fg-subtle' },
    '&[data-group="tools"]': { backgroundColor: 'fg-muted' },
    '&[data-group="messages"]': { backgroundColor: 'accent' },
  }),
  legend: css.class({ display: 'grid', gap: 1, margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 1, color: 'fg-muted' }),
  rowTokens: css.class({ marginLeft: 'auto', color: 'fg', fontVariantNumeric: 'tabular-nums' }),
  compaction: css.class({ display: 'grid', gap: 0.5, paddingTop: 1.5, borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' }),
  compactionHead: css.class({ display: 'flex', alignItems: 'center', gap: 1, margin: 0, color: 'fg' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs' }),
  toggle: css.class({ gap: 0.5, color: 'fg-muted', '&[aria-pressed="true"]': { backgroundColor: 'accent-subtle', color: 'accent-ink' } }),
  // A phone's row holds attach, plan, the model, the ring and Send: Plan keeps its glyph, its word is for screen readers.
  planWord: css.class({ phone: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)' } }),
}

const ThreadContextDef = Html.component({
  name: 'ThreadContext',
  props: ThreadContextProps,
  model: ThreadContextModel,
  message: ThreadContextMessage,
  events: ThreadContextEvents,
})

type View = Html.H<ThreadContextMessage>

const approx = (count: number) => `~${tokens(count)}`

const popover = (h: View, model: ThreadContextModel, report: Report) => {
  const id = (base: string) => headerId(model.facts, base)
  const grouped = groups.map(group => ({
    ...group,
    tokens: report.sections.filter(part => group.sections.includes(part.section)).reduce((sum, part) => sum + part.tokens, 0),
  }))
  const left = Math.max(0, report.compactAt - report.used)
  return h.div
    .attr('id', id('context-sheet'))
    .class(classes(styles.popover, phoneTargets))
    .attr('role', 'dialog')
    .attr('aria-label', 'Context window')
    .on('keydown', ({ key }) => (key === 'Escape' ? ThreadContextMessage.Closed() : undefined), { preventDefault: true })
    .children(
      h.p
        .attr('id', id('context-window'))
        .class(styles.head)
        .children(
          h.span.class(styles.share).children(h.strong.children(`${report.percent}%`), ' of context used'),
          h.span.class(styles.window).children(`${approx(report.used)} / ${tokens(report.size)}`),
        ),
      h.div
        .class(styles.bar)
        .attr('aria-hidden', 'true')
        .children(
          ...grouped.map(group =>
            h.div
              .key(group.id)
              .class(styles.barPart)
              .attr('data-group', group.id)
              .style({ width: `${report.size === 0 ? 0 : Math.min(100, (group.tokens / report.size) * 100)}%` }),
          ),
        ),
      h.ul
        .attr('id', id('context-sections'))
        .class(styles.legend)
        .attr('aria-label', 'Where the tokens go')
        .children(
          ...grouped.map(group =>
            h.li
              .key(group.id)
              .class(styles.row)
              .attr('data-section', group.id)
              .children(
                h.span.class(swatches[group.id]).attr('aria-hidden', 'true'),
                group.label,
                h.span.class(styles.rowTokens).children(approx(group.tokens)),
              ),
          ),
        ),
      h.div
        .attr('id', id('context-compaction'))
        .class(styles.compaction)
        .children(
          h.p
            .class(styles.compactionHead)
            .children(
              h.span.class(iconMasks.compact).attr('aria-hidden', 'true'),
              report.compaction.wouldRun ? 'Compacts before the next call' : `Compacts in ${approx(left)}`,
            ),
          h.p.class(styles.note).children(compactionLine(report)),
        ),
      model.error === '' ? false : h.p.class(inlineError).attr('role', 'alert').children(model.error),
    )
}

/** The context ring beside Send: its title says the share, a click opens the popover above it. */
const meter = (h: View, model: ThreadContextModel) => {
  const id = (base: string) => headerId(model.facts, base)
  const report = model.report
  const level = report === null ? 'low' : levelOf(report.percent, report.compactAt, report.size)
  const label = report === null ? 'Context window' : `${report.percent}% of context used`
  return h.button
    .ref(MeterButton)
    .attr('id', id('context-meter'))
    .class(meterButton)
    .attr('type', 'button')
    .attr('data-level', level)
    .attr('data-percent', report === null ? '' : String(report.percent))
    .attr('aria-label', label)
    .attr('aria-expanded', model.open ? 'true' : 'false')
    .attr('aria-haspopup', 'dialog')
    .attr('aria-controls', id('context-sheet'))
    .attr('title', label)
    .on('click', ThreadContextMessage.Toggled())
    .children(
      h.span
        .class(rings[level])
        .style({ '--context-fill': `${Math.min(100, Math.max(report?.percent ?? 0, 1))}%` })
        .attr('aria-hidden', 'true'),
    )
}

type PlusParts = Component.Headless.Parts<typeof Menu>

/**
 * DSH's `+` at the row's start: a menu, not the file picker itself. Attach files opens the picker (the thread view's
 * own `page.composer.pickfiles`); Plan mode turns read-only planning on or off (`agent.mode`), once the thread exists.
 */
const plusMenu = (h: Html.H<ThreadContextMessage>, model: ThreadContextModel) => {
  const planning = model.report?.mode === 'plan'
  const canPlan = model.facts.threadId !== '' && model.report !== null && !model.busy
  const menuId = `${headerId(model.facts, 'plus-menu')}`
  const triggerId = headerId(model.facts, 'attach')
  return Menu(h, {
    key: 'plus-menu',
    props: {
      open: model.plusOpen,
      id: menuId,
      triggerId: model.plusOpen ? triggerId : null,
      items: [
        { value: 'attach', label: 'Attach files' },
        { value: 'plan', label: 'Plan mode', disabled: !canPlan },
      ],
      side: 'top',
      align: 'start',
    },
    onEmit: {
      Picked: ({ value }) => ThreadContextMessage.PickedPlus({ value }),
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
      Settled: () => undefined,
      RequestedOpen: () => ThreadContextMessage.ToggledPlus({ open: true }),
      RequestedClose: () => ThreadContextMessage.ToggledPlus({ open: false }),
    },
    view: (menu: PlusParts) =>
      h.span.class(styles.anchor).children(
        MenuTrigger(h, {
          element: h.button
            .attr('type', 'button')
            .attr('id', triggerId)
            .attr('aria-label', 'Add files and more')
            .attr('title', 'Add files and more')
            .class(classes(styles.plus, phoneTargets)),
          props: { open: model.plusOpen, popupId: menuId },
          onPress: ThreadContextMessage.ToggledPlus({ open: !model.plusOpen }),
        }).children(h.span.class(iconMasks.plus).attr('aria-hidden', 'true')),
        menu.positioner(h.div.class(styles.menuPositioner)).children(
          menu
            .popup(h.div.class(styles.menuPopup))
            .attr('aria-label', 'Add to the message')
            .children(
              menu
                .item({ element: h.div, value: 'attach' })
                .class(styles.menuEntry)
                .attr('data-plus-action', 'attach')
                .children(h.span.class(iconMasks.attach).attr('aria-hidden', 'true'), h.span.class(styles.menuLabel).children('Attach files')),
              menu
                .checkboxItem({ element: h.div, value: 'plan', checked: planning })
                .class(styles.menuEntry)
                .attr('data-plus-action', 'plan')
                .children(
                  h.span.class(iconMasks.plan).attr('aria-hidden', 'true'),
                  h.span.class(styles.menuLabel).children('Plan mode'),
                  h.span.class(styles.menuHint).children(canPlan ? 'read-only' : 'after the first message'),
                  menu.checkboxItemIndicator({ element: h.span.class(iconMasks.check), value: 'plan' }) ?? false,
                ),
            ),
        ),
      ),
  })
}

const loadFor = (threadId: string) => (threadId === '' ? [] : [LoadContext.make({ threadId })])

const ThreadContextNoDeps = ThreadContextDef.make({
  init: $ => {
    const facts = threadHeaderChannels.of($.props.panel).current()
    const started = $.set({
      facts,
      open: false,
      report: facts.threadId === '' ? null : contextReports.of(facts.threadId).current(),
      busy: false,
      error: '',
      plusOpen: false,
    })
    return $.props.part === 'meter' ? started.run(...loadFor(facts.threadId)) : started
  },
  subscriptions: $ => {
    const threadId = $.model.facts.threadId
    return [
      Subscription.make('facts', threadHeaderChannels.of($.props.panel).changes.pipe(Stream.map(facts => ThreadContextMessage.Received({ facts })))),
      threadId === '' ? false : Subscription.make('reports', threadId, reportsOf),
      threadId === '' || $.props.part !== 'meter' ? false : Subscription.make('turns', threadId, finishedTurns),
    ]
  },
  update: {
    Received: ($, { facts }) => {
      if (facts.threadId === $.model.facts.threadId) return $.evolve({ facts })
      const next = $.set({
        facts,
        open: false,
        report: facts.threadId === '' ? null : contextReports.of(facts.threadId).current(),
        busy: false,
        error: '',
        plusOpen: false,
      })
      return $.props.part === 'meter' ? next.run(...loadFor(facts.threadId)) : next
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
    ToggledPlus: ($, { open }) => $.evolve({ plusOpen: open }),
    PickedPlus: ($, { value }) => {
      const closed = $.evolve({ plusOpen: false })
      if (value === 'attach') return closed.emit(ThreadContextEvents.AttachFiles())
      if (value !== 'plan' || $.model.busy || $.model.facts.threadId === '' || $.model.report === null) return closed
      return closed
        .evolve({ busy: true, error: '' })
        .run(SetAgentMode.make({ threadId: $.model.facts.threadId, mode: $.model.report.mode === 'plan' ? 'build' : 'plan' }))
    },
  },
  view: (h, model) => {
    if (h.props.part === 'plus') return plusMenu(h, model)
    if (model.facts.threadId === '') return h.span
    const report = model.report
    if (h.props.part === 'meter')
      return h.span
        .class(styles.anchor)
        .on('keydown', ({ key }) => (key === 'Escape' && model.open ? ThreadContextMessage.Closed() : undefined), { preventDefault: true })
        .children(
          meter(h, model),
          // A click anywhere else closes it, as DSH's popover does; the layer is transparent and holds no focus.
          model.open ? h.div.class(styles.dismiss).attr('aria-hidden', 'true').on('click', ThreadContextMessage.Closed()) : false,
          model.open && report !== null ? popover(h, model, report) : false,
        )
    const id = (base: string) => headerId(model.facts, base)
    // DSH keeps plan mode out of the row until it is on (the `+` menu and /plan turn it on): then a chip says so, its ×
    // leaves it, and Approve hands the plan to a build turn.
    if (report?.mode !== 'plan')
      return model.error === '' ? h.span : h.span.attr('id', id('mode-error')).class(inlineError).attr('role', 'alert').children(model.error)
    return h.span
      .attr('id', id('mode-bar'))
      .class(styles.part)
      .attr('data-mode', 'plan')
      .children(
        h.span.class(styles.planChip).children(
          h.span.class(iconMasks.plan).attr('aria-hidden', 'true'),
          h.span.class(styles.planWord).children('Plan'),
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ThreadContextMessage.SwitchedMode({ mode: 'build' }) })
            .attr('id', id('plan-toggle'))
            .attr('aria-pressed', 'true')
            .attr('aria-label', 'Leave plan mode')
            .attr('title', 'Leave plan mode')
            .class(classes(styles.chipClose, phoneTargets))
            .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
        ),
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ThreadContextMessage.ApprovedPlan() })
          .attr('id', id('plan-approve'))
          .attr('title', 'Approve the plan and build it')
          .class(classes(buttonClasses.ghostSm, styles.approve, phoneTargets))
          .children(h.span.class(iconMasks.check).attr('aria-hidden', 'true'), 'Approve'),
        model.error === '' || model.open ? false : h.span.attr('id', id('mode-error')).class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

/** The context on Effect UI: its Commands read through the page's connection, provided by the island at mount. */
export const ThreadContext = ThreadContextNoDeps.pipe(
  Component.provide(LoadContext.layer),
  Component.provide(SetAgentMode.layer),
  Component.provide(ApprovePlan.layer),
)
