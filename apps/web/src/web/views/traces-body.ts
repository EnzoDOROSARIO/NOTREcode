import { configSet } from '@maocode/config/contracts'
import { type RunInspection, runsInspect, type TraceDetail, type TraceSpan, type TraceSummary, tracesGet } from '@maocode/observability/traces'
import type { InspectorEvent } from '@maocode/observability/traces-schemas'
import { Effect, Schema } from 'effect'
import { Command, type Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, settingsNote, settingsPanel, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { load, Load, Message, type Model, StartedThread, type TracesOut } from './traces.ts'
import { ButtonStyles, pressable } from '../ui/button.ts'

const failed = (error: unknown) => Effect.succeed(Message.Failed({ message: describeError(error) }))

/**
 * One journal entry as the inspector shows it: the base line plus what the run recorded beyond it — the attempt
 * count when there was more than one, the first line of a skip/timeout/error detail, and the child run it started.
 */
export const inspectionLine = (entry: InspectorEvent) => {
  const base = `${entry.offset} ${entry.kind} ${entry.name} — ${entry.status}${entry.duration === null ? '' : ` (${entry.duration})`}`
  const attempts = entry.attempts > 1 ? ` ×${entry.attempts}` : ''
  const detail = entry.detail === null || entry.detail === '' ? '' : ` · ${entry.detail.split('\n')[0]}`
  const child = entry.childRunId === null || entry.childRunId === undefined ? '' : ` → ${entry.childRunId}`
  return `${base}${attempts}${detail}${child}`
}

const Open = Command.define('OpenTrace', {
  args: { traceId: Schema.String },
  messages: [Message.ReceivedTrace, Message.Failed],
  execute: ({ traceId }: { readonly traceId: string }) =>
    KernelClient.use(client => client.invoke(tracesGet, { traceId })).pipe(
      Effect.map(trace => Message.ReceivedTrace({ trace })),
      Effect.catch(failed),
    ),
})

const Inspect = Command.define('InspectRun', {
  args: { runId: Schema.String },
  messages: [Message.ReceivedInspection, Message.Failed],
  execute: ({ runId }: { readonly runId: string }) =>
    KernelClient.use(client => client.invoke(runsInspect, { runId })).pipe(
      Effect.map(inspection => Message.ReceivedInspection({ inspection })),
      Effect.catch(failed),
    ),
})

/** Tracing is off by default (a span per call costs ~5x a direct call): this turns it on live, then lists. */
const TurnOn = Command.define('TurnTracingOn', {
  messages: [Message.Loaded, Message.Off, Message.Failed],
  execute: KernelClient.use(client => client.invoke(configSet, { key: 'tracing.enabled', value: true })).pipe(Effect.andThen(load), Effect.catch(failed)),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, TracesOut, KernelClient>>(message, {
    Refresh: () => ({ model, commands: [Load()] }),
    StartThread: () => ({ model, outMessage: StartedThread.make({}) }),
    Loaded: ({ traces }) => ({ model: { ...model, available: 'on', traces, busy: false, error: '' } }),
    Off: () => ({ model: { ...model, available: 'off', busy: false } }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
    Opened: ({ traceId }) => ({ model: { ...model, busy: true, error: '' }, commands: [Open({ traceId })] }),
    ReceivedTrace: ({ trace }) => ({ model: { ...model, busy: false, selected: trace, inspection: null } }),
    RunTyped: ({ value }) => ({ model: { ...model, runId: value } }),
    Inspected: () =>
      model.runId.trim() === ''
        ? { model: { ...model, error: 'Paste a run id (from `mao runs list` or the run card) to inspect it.' } }
        : { model: { ...model, busy: true, error: '' }, commands: [Inspect({ runId: model.runId.trim() })] },
    ReceivedInspection: ({ inspection }) => ({ model: { ...model, busy: false, inspection, selected: null } }),
    Closed: () => ({ model: { ...model, selected: null, inspection: null }, commands: [Load()] }),
    TurnedOn: () => ({ model: { ...model, busy: true, error: '' }, commands: [TurnOn()] }),
  })

const ActionStyle = ButtonStyles.secondarySm
const PrimaryStyle = ButtonStyles.primarySm

const styles = {
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    rowGap: 0.25,
    alignItems: 'center',
    columnGap: 2,
    width: '100%',
    minHeight: '44px',
    paddingBlock: 1,
    paddingInline: 1.75,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-muted' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
  }),
  item: css.class({ '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  name: css.class({ fontFamily: 'mono', fontSize: 'sm' }),
  meta: css.class({ color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', minWidth: 0 }),
  failed: css.class({ color: 'danger-ink' }),
  heading: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  bar: css.class({ display: 'flex', gap: 1, alignItems: 'end', flexWrap: 'wrap' }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, flex: 1, minWidth: '12rem', fontSize: 'xs', color: 'fg-muted' }),
  input: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '32px',
    paddingBlock: 0.5,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontFamily: 'mono',
    fontSize: 'sm',
    _focus: { borderColor: 'border-strong' },
    phone: { minHeight: '44px' },
  }),
  waterfall: css.class({ margin: 0, padding: 0, listStyle: 'none', fontSize: 'sm' }),
  span: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr) 4.5rem',
    alignItems: 'center',
    columnGap: 1,
    minHeight: '26px',
    phone: { gridTemplateColumns: 'minmax(0, 1fr) 4.5rem' },
  }),
  track: css.class({ position: 'relative', height: '10px', borderRadius: 'full', backgroundColor: 'bg-muted', phone: { display: 'none' } }),
  fill: css.class({
    position: 'absolute',
    insetBlock: 0,
    minWidth: '2px',
    borderRadius: 'full',
    backgroundColor: 'accent',
    '&[data-status="error"]': { backgroundColor: 'danger' },
  }),
  ms: css.class({ textAlign: 'right', color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  lines: css.class({ margin: 0, paddingLeft: 2, fontSize: 'sm', '& li + li': { marginTop: 0.5 } }),
}

const spans = (count: number) => `${count} span${count === 1 ? '' : 's'}`

const ms = (value: number) => (value < 10 ? value.toFixed(1) : String(Math.round(value)))

const time = (epoch: number) => new Date(epoch).toISOString().slice(11, 19)

const traceRow = (trace: TraceSummary, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    trace.traceId,
    [h.Class(styles.item)],
    [
      h.button(
        [
          h.Type('button'),
          h.Class(styles.row),
          h.DataAttribute('trace', trace.traceId),
          h.DataAttribute('run', trace.runId ?? ''),
          h.OnClick(Message.Opened({ traceId: trace.traceId })),
        ],
        [
          h.span([h.Class(classes(styles.name, truncate))], [trace.name]),
          h.span(
            [h.Class(classes(styles.meta, trace.errors > 0 && styles.failed))],
            [`${time(trace.startedAt)} · ${ms(trace.durationMs)} ms · ${spans(trace.spans)}${trace.errors === 0 ? '' : ` · ${trace.errors} failed`}`],
          ),
        ],
      ),
    ],
  )

/** One row per span: indented name, a bar placed on the trace's time axis, the duration. */
const waterfall = (options: { readonly id: string; readonly tree: ReadonlyArray<TraceSpan>; readonly total: number; readonly h: HtmlBuilder<Message> }) => {
  const h = options.h
  const total = Math.max(options.total, 0.001)
  return h.ul(
    [h.Id(options.id), h.Class(styles.waterfall)],
    options.tree.map(span =>
      h.keyed('li')(
        span.spanId,
        [h.Class(styles.span), h.DataAttribute('status', span.status)],
        [
          h.span(
            [
              h.Class(classes(styles.name, truncate, span.status === 'error' && styles.failed)),
              h.Style({ paddingLeft: `${span.depth * 12}px` }),
              h.Title(span.name),
            ],
            [span.name],
          ),
          h.span(
            [h.Class(styles.track), h.AriaHidden(true)],
            [
              h.span(
                [
                  h.Class(styles.fill),
                  h.DataAttribute('status', span.status),
                  h.Style({
                    left: `${Math.min(100, (span.offsetMs / total) * 100)}%`,
                    width: `${Math.max(0, Math.min(100, (span.durationMs / total) * 100))}%`,
                  }),
                ],
                [],
              ),
            ],
          ),
          h.span([h.Class(styles.ms)], [`${ms(span.durationMs)} ms`]),
        ],
      ),
    ),
  )
}

const traceDetail = (trace: TraceDetail, h: HtmlBuilder<Message>) =>
  h.div(
    [h.Id('trace-detail'), h.Class(styles.section)],
    [
      h.div(
        [h.Class(styles.bar)],
        [
          h.h3([h.Class(styles.heading)], [`${trace.name} · ${ms(trace.durationMs)} ms`]),
          Button.view({ label: 'Back', style: ActionStyle, onClick: Message.Closed(), attributes: { button: [h.Id('trace-back')] } }, h),
        ],
      ),
      h.p(
        [h.Class(styles.meta)],
        [
          [
            spans(trace.spans),
            trace.errors === 0 ? '' : `${trace.errors} failed`,
            trace.runId === null ? '' : `run ${trace.runId}`,
            trace.planIdentity === null ? '' : `plan ${trace.planIdentity}`,
          ]
            .filter(part => part !== '')
            .join(' · '),
        ],
      ),
      waterfall({ id: 'trace-spans', tree: trace.tree, total: trace.durationMs, h }),
    ],
  )

const inspectionView = (inspection: RunInspection, h: HtmlBuilder<Message>) =>
  h.div(
    [h.Id('run-inspection'), h.Class(styles.section)],
    [
      h.div(
        [h.Class(styles.bar)],
        [
          h.h3(
            [h.Class(styles.heading)],
            [`${inspection.run.kind} · ${inspection.run.state}${inspection.duration === null ? '' : ` · ${inspection.duration}`}`],
          ),
          Button.view({ label: 'Back', style: ActionStyle, onClick: Message.Closed(), attributes: { button: [h.Id('inspection-back')] } }, h),
        ],
      ),
      h.p([h.Class(classes(styles.meta, truncate))], [`run ${inspection.run.runId}${inspection.run.reason === null ? '' : ` · ${inspection.run.reason}`}`]),
      h.h3([h.Class(styles.heading)], ['Timeline']),
      inspection.timeline.length === 0
        ? h.p([h.Class(settingsNote)], ['No journal entries.'])
        : h.ol(
            [h.Id('inspection-timeline'), h.Class(styles.lines)],
            inspection.timeline.map((entry, index) => h.keyed('li')(`${index}`, [], [inspectionLine(entry)])),
          ),
      h.h3([h.Class(styles.heading)], ['Spans']),
      ...(inspection.traces.length === 0
        ? [h.p([h.Class(settingsNote)], ['No stored trace touched this run: tracing was off while it ran.'])]
        : inspection.traces.map((trace, index) => waterfall({ id: `inspection-spans-${index}`, tree: trace.tree, total: trace.durationMs, h }))),
      h.h3([h.Class(styles.heading)], ['Decisions']),
      inspection.decisions.length === 0
        ? h.p([h.Class(settingsNote)], ['No guard verdict recorded for these calls.'])
        : h.ul(
            [h.Id('inspection-decisions'), h.Class(styles.lines)],
            inspection.decisions.map(entry =>
              h.keyed('li')(
                `${entry.sequence}`,
                [],
                [`${entry.verdict._tag} by ${entry.contribution} on ${entry.operationId}${'reason' in entry.verdict ? `: ${entry.verdict.reason}` : ''}`],
              ),
            ),
          ),
      h.h3([h.Class(styles.heading)], ['Usage']),
      inspection.usage === null || inspection.usage.length === 0
        ? h.p([h.Class(settingsNote)], ['No usage recorded in the run thread.'])
        : h.ul(
            [h.Id('inspection-usage'), h.Class(styles.lines)],
            inspection.usage.map(group =>
              h.keyed('li')(
                group.key ?? 'none',
                [],
                [
                  `${group.key ?? 'unknown'} · ${group.calls} calls · ${group.inputTokens + group.outputTokens} tokens · $${(group.costMicros / 1_000_000).toFixed(4)}`,
                ],
              ),
            ),
          ),
      ...inspection.missing.map(missing => h.p([h.Class(settingsNote)], [`Not joined: ${missing}`])),
    ],
  )

const view = defineView<Model, Message>((model, h) =>
  h.section(
    [h.Id('traces'), h.Class(settingsPanel)],
    [
      ...(model.available === 'off'
        ? [
            h.p([h.Id('traces-off'), h.Class(settingsNote)], ['Tracing is off: no span is recorded until it is on (each call then costs a little more).']),
            Button.view({ label: 'Turn tracing on', style: PrimaryStyle, onClick: Message.TurnedOn(), attributes: { button: [h.Id('traces-on')] } }, h),
          ]
        : model.selected !== null
          ? [traceDetail(model.selected, h)]
          : model.inspection !== null
            ? [inspectionView(model.inspection, h)]
            : [
                h.div(
                  [h.Id('inspect-form'), h.Class(styles.bar)],
                  [
                    h.label(
                      [h.Class(styles.field), h.For('inspect-run')],
                      [
                        'Run id',
                        h.input([
                          h.Id('inspect-run'),
                          h.Class(styles.input),
                          h.Type('text'),
                          h.Value(model.runId),
                          h.OnInput(value => Message.RunTyped({ value })),
                        ]),
                      ],
                    ),
                    Button.view({ label: 'Inspect run', style: PrimaryStyle, onClick: Message.Inspected(), attributes: { button: [h.Id('inspect-go')] } }, h),
                    Button.view({ label: 'Refresh', style: ActionStyle, onClick: Message.Refresh(), attributes: { button: [h.Id('traces-refresh')] } }, h),
                  ],
                ),
                model.traces.length === 0
                  ? h.div(
                      [h.Id('traces-empty-block')],
                      [
                        h.p(
                          [h.Id('traces-empty'), h.Class(settingsNote)],
                          [model.available === 'loading' ? 'Loading traces…' : 'No stored traces yet: run something.'],
                        ),
                        // The list is empty: one thread is what puts a trace in it.
                        ...(model.available === 'loading'
                          ? []
                          : [
                              Button.view(
                                {
                                  label: 'Start a thread',
                                  style: PrimaryStyle,
                                  onClick: Message.StartThread(),
                                  attributes: { button: [h.Id('traces-start-thread'), h.Class(pressable)] },
                                },
                                h,
                              ),
                            ]),
                      ],
                    )
                  : h.ul(
                      [h.Id('traces-list'), h.Class(styles.list)],
                      model.traces.map(trace => traceRow(trace, h)),
                    ),
              ]),
      model.error === '' ? h.p([h.Id('traces-error')], []) : h.p([h.Id('traces-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
    ],
  ),
)

export const body: Bundle.Body<Model, Message, void, TracesOut, KernelClient, void> = { update, view }
