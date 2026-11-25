import { agentContext } from '@maocode/agent-loop/context'
import { agentMode, agentPlanApprove } from '@maocode/agent-loop/modes'
import { Effect, Option, Schema } from 'effect'
import { Command, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { type Inputs, Message, type Model, type Report } from './thread-context.ts'
import { ButtonStyles } from '../ui/button.ts'
import { scopedId } from '../id-scope.ts'

/** Tells the shell a turn started, so the header follows it like one started from the composer. */
const StartedRun = Schema.TaggedStruct('StartedRun', { runId: Schema.String })
export type ThreadContextOut = typeof StartedRun.Type

const failed = (error: unknown) => Effect.succeed(Message.Failed({ message: describeError(error) }))

const load = (threadId: string) =>
  KernelClient.use(client => client.invoke(agentContext, { threadId })).pipe(
    Effect.map(context =>
      Message.Loaded({
        report: {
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
        },
      }),
    ),
    Effect.catch(failed),
  )

const Load = Command.define('LoadContext', {
  args: { threadId: Schema.String },
  messages: [Message.Loaded, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) => load(threadId),
})

const SetMode = Command.define('SetAgentMode', {
  args: { threadId: Schema.String, mode: Schema.Literals(['build', 'plan']) },
  messages: [Message.Loaded, Message.Failed],
  execute: ({ threadId, mode }: { readonly threadId: string; readonly mode: 'build' | 'plan' }) =>
    KernelClient.use(client => client.invoke(agentMode, { threadId, mode })).pipe(Effect.andThen(load(threadId)), Effect.catch(failed)),
})

const Approve = Command.define('ApprovePlan', {
  args: { threadId: Schema.String },
  messages: [Message.Approved, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) =>
    KernelClient.use(client => client.invoke(agentPlanApprove, { threadId })).pipe(
      Effect.map(approved => Message.Approved({ runId: approved.runId })),
      Effect.catch(failed),
    ),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, ThreadContextOut, KernelClient>>(message, {
    Refresh: () => (model.threadId === '' ? { model } : { model, commands: [Load({ threadId: model.threadId })] }),
    // Loads cross (thread opened, turn finished, sheet opened): an older prompt never replaces a newer one.
    Loaded: ({ report }) => ({
      model: { ...model, report: model.report !== null && model.report.through > report.through ? model.report : report, busy: false, error: '' },
    }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
    Toggled: () =>
      model.open
        ? { model: { ...model, open: false } }
        : { model: { ...model, open: true }, commands: model.threadId === '' ? [] : [Load({ threadId: model.threadId })] },
    Closed: () => ({ model: { ...model, open: false } }),
    SwitchedMode: ({ mode }) =>
      model.busy || model.threadId === '' ? { model } : { model: { ...model, busy: true, error: '' }, commands: [SetMode({ threadId: model.threadId, mode })] },
    ApprovedPlan: () =>
      model.busy || model.threadId === '' ? { model } : { model: { ...model, busy: true, error: '' }, commands: [Approve({ threadId: model.threadId })] },
    Approved: ({ runId }) => ({
      model: { ...model, busy: false, report: model.report === null ? null : { ...model.report, mode: 'build' } },
      commands: [Load({ threadId: model.threadId })],
      ...(runId === null ? {} : { outMessage: StartedRun.make({ runId }) }),
    }),
  })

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

const ring = css.class({ flex: 'none', width: '14px', height: '14px', transform: 'rotate(-90deg)' })
const ringTrack = css.class({ stroke: 'border-strong' })
const ringFill = css.class({ stroke: 'accent', '[data-level="high"] &': { stroke: 'warning' }, '[data-level="full"] &': { stroke: 'danger' } })

/** The share of the window as a ring: its circumference is 2π·5 ≈ 31.4 units. */
const ringView = <M>(percent: number, h: HtmlBuilder<M>): Html =>
  h.svg(
    [h.Class(ring), h.ViewBox('0 0 14 14'), h.AriaHidden(true)],
    [
      h.circle([h.Class(ringTrack), h.Cx('7'), h.Cy('7'), h.R('5'), h.Fill('none'), h.StrokeWidth('2')], []),
      h.circle(
        [
          h.Class(ringFill),
          h.Cx('7'),
          h.Cy('7'),
          h.R('5'),
          h.Fill('none'),
          h.StrokeWidth('2'),
          h.StrokeLinecap('round'),
          h.StrokeDasharray(`${Math.min(100, Math.max(percent, 1)) * 0.314} 31.4`),
        ],
        [],
      ),
    ],
  )

const levelOf = (percent: number, compactAt: number, size: number) =>
  percent >= (compactAt / size) * 100 ? 'full' : percent >= (compactAt / size) * 60 ? 'high' : 'low'

const ToggleStyle = ButtonStyles.ghostSm
const ApproveStyle = ButtonStyles.primarySm
const CloseStyle = ButtonStyles.icon

const styles = {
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
}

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

const sheet = (model: Model, report: Report, h: HtmlBuilder<Message>) => {
  const level = levelOf(report.percent, report.compactAt, report.size)
  return h.div(
    [
      h.Id(scopedId('context-sheet')),
      h.Class(classes(styles.panel, phoneTargets)),
      h.Role('dialog'),
      h.AriaLabel('Context window'),
      h.OnKeyDownPreventDefault(key => (key === 'Escape' ? Option.some(Message.Closed()) : Option.none())),
    ],
    [
      h.div(
        [h.Class(styles.head)],
        [
          h.h2([h.Class(styles.heading)], [`Context · ${report.mode} mode`]),
          Button.view(
            {
              label: 'Close',
              icon: icon('close', h, 'xs'),
              style: CloseStyle,
              onClick: Message.Closed(),
              attributes: { button: [h.Id(scopedId('context-close'))] },
            },
            h,
          ),
        ],
      ),
      h.p([h.Id(scopedId('context-window')), h.Class(styles.summary)], [`${tokens(report.used)} of ${tokens(report.size)} tokens · ${report.percent}%`]),
      h.div(
        [h.Class(styles.meter)],
        [h.div([h.Class(styles.fill), h.DataAttribute('level', level), h.Style({ width: `${Math.min(100, report.percent)}%` })], [])],
      ),
      h.ul(
        [h.Id(scopedId('context-sections')), h.Class(styles.sections), h.AriaLabel('Where the tokens go')],
        report.sections.map(part =>
          h.li(
            [h.Class(styles.section), h.DataAttribute('section', part.section)],
            [
              h.span([h.Class(styles.name)], [part.section]),
              h.div(
                [h.Class(styles.bar)],
                [
                  h.div(
                    [
                      h.Class(styles.barFill),
                      h.DataAttribute('prefix', part.prefix ? 'true' : 'false'),
                      h.Style({ width: `${report.used === 0 ? 0 : Math.min(100, (part.tokens / report.used) * 100)}%` }),
                    ],
                    [],
                  ),
                ],
              ),
              h.span([h.Class(styles.tokens)], [`${tokens(part.tokens)}`]),
            ],
          ),
        ),
      ),
      h.p(
        [h.Id(scopedId('context-cache')), h.Class(styles.note)],
        [
          report.cache === null
            ? `Frozen prefix ${tokens(report.prefixTokens)} tokens; no calls recorded yet.`
            : `Frozen prefix ${tokens(report.prefixTokens)} tokens · cache hit ${report.cache.hitPercent}% over ${report.cache.calls} ${report.cache.calls === 1 ? 'call' : 'calls'}.`,
        ],
      ),
      h.p([h.Id(scopedId('context-compaction')), h.Class(styles.note)], [compactionLine(report)]),
      ...(model.error === '' ? [] : [h.p([h.Class(inlineError), h.Role('alert')], [model.error])]),
    ],
  )
}

/** The window meter: in the header on a wide screen, beside Plan above the composer on a phone (the header is full there). */
const meter = (model: Model, h: HtmlBuilder<Message>, place: 'header' | 'bar') => {
  const report = model.report
  return h.button(
    [
      h.Id(scopedId(place === 'header' ? 'context-meter' : 'context-meter-bar')),
      h.Class(classes(meterChip, place === 'header' ? styles.wideOnly : styles.phoneOnly)),
      h.Type('button'),
      h.DataAttribute('level', report === null ? 'low' : levelOf(report.percent, report.compactAt, report.size)),
      h.AriaLabel('Context window'),
      h.AriaExpanded(model.open),
      h.AriaHasPopup('dialog'),
      h.AriaControls(scopedId('context-sheet')),
      h.Title(report === null ? 'Context window' : `${report.used} of ${report.size} tokens`),
      h.OnClick(Message.Toggled()),
    ],
    [ringView(report?.percent ?? 0, h), report === null ? '…' : `${report.percent}%`],
  )
}

const view = defineView<Model, Message, Inputs>((model, inputs, h) => {
  if (model.threadId === '') return h.span([], [])
  const report = model.report
  if (inputs.part === 'header') return meter(model, h, 'header')
  const planning = report?.mode === 'plan'
  return h.div(
    [h.Id(scopedId('mode-bar')), h.Class(classes(styles.modeBar, phoneTargets)), h.DataAttribute('mode', planning ? 'plan' : 'build')],
    [
      meter(model, h, 'bar'),
      Button.view(
        {
          label: 'Plan',
          icon: icon('plan', h, 'xs'),
          style: ToggleStyle,
          disabled: model.busy || report === null,
          onClick: Message.SwitchedMode({ mode: planning ? 'build' : 'plan' }),
          attributes: {
            button: [h.Id(scopedId('plan-toggle')), h.AriaPressed(planning ? 'true' : 'false'), h.Title(planning ? 'Leave plan mode' : 'Plan mode: read-only')],
          },
        },
        h,
      ),
      ...(planning
        ? [
            Button.view(
              {
                label: 'Approve plan',
                style: ApproveStyle,
                disabled: model.busy,
                onClick: Message.ApprovedPlan(),
                attributes: { button: [h.Id(scopedId('plan-approve'))] },
              },
              h,
            ),
          ]
        : []),
      ...(model.error === '' || model.open ? [] : [h.span([h.Id(scopedId('mode-error')), h.Class(inlineError), h.Role('alert')], [model.error])]),
      // One sheet for both meters: fixed under the header's right edge, so it opens the same from either.
      ...(model.open && report !== null ? [sheet(model, report, h)] : []),
    ],
  )
})

export const body: Bundle.Body<Model, Message, void, ThreadContextOut, KernelClient, Inputs> = { update, view }
