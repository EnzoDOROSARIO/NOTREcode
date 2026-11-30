import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { configSet } from '@maocode/config/contracts'
import { runsInspect, tracesGet, tracesList } from '@maocode/observability/traces'
import { type InspectorEvent, RunInspection, TraceDetail, type TraceSpan, TraceSummary } from '@maocode/observability/traces-schemas'
import { Context, Effect, Option, Schema, Stream } from 'effect'
import { classes, inlineError, settingsNote, settingsPanel, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { PageUrl } from '../url-state.ts'
import { buttonClasses } from '../ui/button-classes.ts'

/**
 * Settings › Traces as an Effect UI island (`effect-ui/island.ts`): the local trace store (`traces.list`, `traces.get`) as
 * a list and a span waterfall, and the run inspector (`runs.inspect`), over the page's connection. It reads its own data,
 * so the shell hands it no props, and its empty list's Start a thread leaves as one event
 * (`plans/30-effect-ui.md`, phase 1).
 */
export const TracesMessage = UiSchema.TaggedEnum({
  Loaded: { traces: Schema.Array(TraceSummary) },
  Off: {},
  Failed: { message: Schema.String },
  Opened: { traceId: Schema.String },
  /** The address bar moved (Back or Forward): open the trace and the filters it names, or the list when it names none. */
  OpenedByUrl: { traceId: Schema.String },
  /** The list's status filter: every stored trace, or only the ones a span failed in. */
  ChoseStatus: { status: Schema.Literals(['all', 'error']) },
  /** The list's operation filter: the operation id a trace started from, or `''` for every operation. */
  ChoseOperation: { operation: Schema.String },
  /** Back to every trace: the one way out of a filter that matches nothing. */
  ClearedFilters: {},
  /** One span's fold: its children are drawn, or rolled up into its row. */
  ToggledFold: { spanId: Schema.String },
  /** Every branch off the slowest path at once, or all of them back when they are already folded. */
  ToggledFolds: {},
  ReceivedTrace: { trace: TraceDetail },
  RunTyped: { value: Schema.String },
  Inspected: {},
  ReceivedInspection: { inspection: RunInspection },
  Closed: {},
  TurnedOn: {},
  StartThread: {},
  Refresh: {},
})

/** What the island tells the page: its empty list's "Start a thread" opens a new-thread page. */
export const TracesEvents = UiSchema.TaggedEnum({ RequestedNewThread: {} })

/** A trace's status filter, as the address bar carries it. */
const TraceStatusParam = Schema.Literals(['all', 'error'])
type TraceStatus = typeof TraceStatusParam.Type

/** The two parameters this view owns: a link to a filtered list names them, and the plugin parameters ride along. */
const filterParams = { status: 'traceStatus', operation: 'traceOp' } as const

/**
 * The filters the address bar names, through `PageUrl`: a value it cannot decode, or none at all, is the default, so a
 * link written by another version still opens the list instead of failing.
 */
const urlFilters = (): { readonly status: TraceStatus; readonly operation: string } => {
  const params = new URLSearchParams(PageUrl.search())
  return {
    status: Option.getOrElse(Schema.decodeUnknownOption(TraceStatusParam)(params.get(filterParams.status) ?? ''), () => 'all'),
    operation: params.get(filterParams.operation) ?? '',
  }
}

/** Writes the filters a person picked: a default is no parameter at all, so a link carries only the narrowing. */
const writeFilters = (status: TraceStatus, operation: string): void => {
  PageUrl.write({ [filterParams.status]: status === 'all' ? null : status, [filterParams.operation]: operation === '' ? null : operation })
}

/** The spans the tree draws: a folded span's descendants are left out, which is what makes a deep trace readable. */
const visibleSpans = (tree: ReadonlyArray<TraceSpan>, folded: ReadonlyArray<string>) => {
  const hiddenAt: Array<number> = []
  const rows: Array<{ readonly span: TraceSpan; readonly index: number }> = []
  for (const [index, span] of tree.entries()) {
    while (hiddenAt.length > 0 && span.depth <= (hiddenAt[hiddenAt.length - 1] ?? 0)) hiddenAt.pop()
    if (hiddenAt.length > 0) continue
    rows.push({ span, index })
    if (folded.includes(span.spanId)) hiddenAt.push(span.depth)
  }
  return rows
}

/** The deepest level the tree indents for: past it a span keeps the same offset, so a phone never runs out of room. */
const maxIndentLevel = 8

/** A span's offset from the tree's left edge, in px: 8 a level, which is what fits a 390 px phone. */
const indentOf = (depth: number): number => Math.min(depth, maxIndentLevel) * 8

/** How many spans `tree[index]` holds directly: the readout on its fold. */
const childCountAt = (tree: ReadonlyArray<TraceSpan>, index: number): number => {
  const depth = tree[index]?.depth ?? 0
  let count = 0
  for (let at = index + 1; at < tree.length; at += 1) {
    const candidate = tree[at]
    if (candidate === undefined || candidate.depth <= depth) break
    if (candidate.depth === depth + 1) count += 1
  }
  return count
}

/**
 * The slowest chain from the root down, one span per level: the branch a person opens a trace to read. `traces.get`
 * answers a depth-first list with each span's `depth`, so the chain is found by walking it, never by trusting ids.
 */
const slowestPath = (tree: ReadonlyArray<TraceSpan>): ReadonlyArray<string> => {
  const first = tree[0]
  if (first === undefined) return []
  const top = Math.min(...tree.map(span => span.depth))
  let root = tree.findIndex(span => span.depth === top)
  for (const [index, span] of tree.entries()) {
    if (span.depth === top && span.durationMs > (tree[root]?.durationMs ?? 0)) root = index
  }
  const path: Array<string> = []
  let at = root
  while (at !== -1) {
    const span = tree[at]
    if (span === undefined) break
    path.push(span.spanId)
    let slowest = -1
    for (let index = at + 1; index < tree.length; index += 1) {
      const candidate = tree[index]
      if (candidate === undefined || candidate.depth <= span.depth) break
      if (candidate.depth === span.depth + 1 && candidate.durationMs > (tree[slowest]?.durationMs ?? -1)) slowest = index
    }
    at = slowest
  }
  return path
}

/**
 * The spans one click folds away: every span holding several spans off the slowest path, so a six-level trace becomes the
 * branch a person opened it to read. A trace arrives with every span drawn — a fold never hides a call on its own — and
 * a span holding one span is left out, because hiding a single row buys nothing.
 */
const slowestBranches = (tree: ReadonlyArray<TraceSpan>): ReadonlyArray<string> => {
  const open = slowestPath(tree)
  return tree.flatMap((span, index) => (childCountAt(tree, index) > 1 && !open.includes(span.spanId) ? [span.spanId] : []))
}

/** Whether every branch off the slowest path is already folded: the one state where the control opens them again. */
const branchesFolded = (tree: ReadonlyArray<TraceSpan>, folded: ReadonlyArray<string>): boolean => {
  const branches = slowestBranches(tree)
  return branches.length > 0 && branches.every(spanId => folded.includes(spanId))
}

/** The operations the list can be narrowed to: the ones its traces came from, and whichever the URL already names. */
const operationChoices = (traces: ReadonlyArray<TraceSummary>, chosen: string): ReadonlyArray<string> => {
  const found = new Set<string>()
  for (const trace of traces) if (trace.operationId !== null && trace.operationId !== '') found.add(trace.operationId)
  const sorted = [...found].sort()
  return chosen !== '' && !found.has(chosen) ? [chosen, ...sorted] : sorted
}

/** The traces the status and operation filters draw. */
const filteredTraces = (traces: ReadonlyArray<TraceSummary>, status: TraceStatus, operation: string): ReadonlyArray<TraceSummary> =>
  traces.filter(trace => (status === 'all' || trace.errors > 0) && (operation === '' || trace.operationId === operation))

/** The newest traces; a missing `traces.list` means the tracing plugin is off. */
const listTraces = (client: Context.Service.Shape<typeof KernelClient>) =>
  client.invoke(tracesList, { limit: 50 }).pipe(
    Effect.map(result => TracesMessage.Loaded({ traces: result.traces })),
    // The server reports an operation no loaded plugin serves like an unexposed one (so callers cannot probe): tracing is off.
    Effect.catch(error => {
      const description = describeError(error)
      return Effect.succeed(
        description.startsWith('ResolutionError') || (description.startsWith('OperationDenied') && description.includes('traces.list'))
          ? TracesMessage.Off()
          : TracesMessage.Failed({ message: description }),
      )
    }),
  )

export class LoadTraces extends Command.Service<LoadTraces>()('traces-island/LoadTraces', {
  args: {},
  success: TracesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () => listTraces(client)
    }),
  )
}

export class OpenTrace extends Command.Service<OpenTrace>()('traces-island/OpenTrace', {
  args: { traceId: Schema.String },
  success: TracesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ traceId }: { readonly traceId: string }) =>
        client.invoke(tracesGet, { traceId }).pipe(
          Effect.map(trace => TracesMessage.ReceivedTrace({ trace })),
          Effect.catch(error => Effect.succeed(TracesMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

export class InspectRun extends Command.Service<InspectRun>()('traces-island/InspectRun', {
  args: { runId: Schema.String },
  success: TracesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ runId }: { readonly runId: string }) =>
        client.invoke(runsInspect, { runId }).pipe(
          Effect.map(inspection => TracesMessage.ReceivedInspection({ inspection })),
          Effect.catch(error => Effect.succeed(TracesMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** Tracing is off by default (a span per call costs ~5x a direct call): this turns it on live, then lists. */
export class TurnOnTracing extends Command.Service<TurnOnTracing>()('traces-island/TurnOnTracing', {
  args: {},
  success: TracesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(configSet, { key: 'tracing.enabled', value: true }).pipe(
          Effect.andThen(listTraces(client)),
          Effect.catch(error => Effect.succeed(TracesMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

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
  /** A span's name cell: the tree's indent and its fold, then the name it can truncate. */
  nameCell: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }),
  /** The fold of a span that holds others: a caret and how many, which is all a collapsed span shows of its subtree. */
  fold: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    minHeight: '20px',
    paddingInline: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    '&::before': { content: '"▸"', marginRight: 0.25 },
    '&[aria-expanded="true"]::before': { content: '"▾"' },
    _hover: { backgroundColor: 'bg-muted' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    phone: { minHeight: '44px' },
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

const TracesDef = Html.component({
  name: 'Traces',
  model: Schema.Struct({
    /** `off` while the tracing plugin is not loaded (its operations are missing): turning it on is one click. */
    available: Schema.Literals(['loading', 'off', 'on']),
    traces: Schema.Array(TraceSummary),
    /** The open trace's span tree, or the run inspection; one detail at a time. */
    selected: Schema.NullOr(TraceDetail),
    inspection: Schema.NullOr(RunInspection),
    runId: Schema.String,
    busy: Schema.Boolean,
    error: Schema.String,
    /** The list's filters: the address bar's, so a reload and Back draw the list a link names. */
    status: TraceStatusParam,
    operation: Schema.String,
    /** The span ids whose children are rolled up: nothing on arrival, the branches off the slowest path on one click. */
    folded: Schema.Array(Schema.String),
  }),
  message: TracesMessage,
  events: TracesEvents,
})

const spans = (count: number) => `${count} span${count === 1 ? '' : 's'}`

const ms = (value: number) => (value < 10 ? value.toFixed(1) : String(Math.round(value)))

const time = (epoch: number) => new Date(epoch).toISOString().slice(11, 19)

const traceRow = TracesDef.fragment((h, trace: TraceSummary) =>
  h.li
    .key(trace.traceId)
    .class(styles.item)
    .children(
      h.button
        .attr('type', 'button')
        .class(styles.row)
        .attr('data-trace', trace.traceId)
        .attr('data-run', trace.runId ?? '')
        .on('click', () => TracesMessage.Opened({ traceId: trace.traceId }))
        .children(
          h.span.class(classes(styles.name, truncate)).children(trace.name),
          h.span
            .class(classes(styles.meta, trace.errors > 0 && styles.failed))
            .children(`${time(trace.startedAt)} · ${ms(trace.durationMs)} ms · ${spans(trace.spans)}${trace.errors === 0 ? '' : ` · ${trace.errors} failed`}`),
        ),
    ),
)

/** One row per span: a fold, the indented name, a bar placed on the trace's time axis, the duration flush right. */
const waterfall = TracesDef.fragment(
  (
    h,
    options: {
      readonly id: string
      readonly tree: ReadonlyArray<TraceSpan>
      readonly total: number
      readonly folded: ReadonlyArray<string>
    },
  ) => {
    const total = Math.max(options.total, 0.001)
    return h.ul
      .attr('id', options.id)
      .class(styles.waterfall)
      .children(
        ...visibleSpans(options.tree, options.folded).map(({ span, index }) => {
          const children = childCountAt(options.tree, index)
          const open = !options.folded.includes(span.spanId)
          return h.li
            .key(span.spanId)
            .class(styles.span)
            .attr('data-span', span.spanId)
            .attr('data-depth', `${span.depth}`)
            .attr('data-indent', `${indentOf(span.depth)}`)
            .attr('data-status', span.status)
            .children(
              h.span
                .class(styles.nameCell)
                .attr('data-span-cell', '')
                // The tree's indent is measured, not styled: 8 px a level, capped so a deep trace stays on a phone.
                .style({ paddingLeft: `${indentOf(span.depth)}px` })
                .children(
                  ...(children === 0
                    ? []
                    : [
                        h.button
                          .attr('type', 'button')
                          .class(styles.fold)
                          .attr('data-span-fold', span.spanId)
                          .attr('aria-expanded', open ? 'true' : 'false')
                          .attr('aria-label', `${open ? 'Fold' : 'Open'} ${span.name}: ${spans(children)} inside`)
                          .on('click', () => TracesMessage.ToggledFold({ spanId: span.spanId }))
                          .children(spans(children)),
                      ]),
                  h.span
                    .class(classes(styles.name, truncate, span.status === 'error' && styles.failed))
                    .attr('title', span.name)
                    .attr('data-span-name', '')
                    .children(span.name),
                ),
              h.span
                .class(styles.track)
                .attr('aria-hidden', 'true')
                .children(
                  h.span
                    .class(styles.fill)
                    .attr('data-status', span.status)
                    .style({
                      left: `${Math.min(100, (span.offsetMs / total) * 100)}%`,
                      width: `${Math.max(0, Math.min(100, (span.durationMs / total) * 100))}%`,
                    })
                    .children(),
                ),
              h.span
                .class(styles.ms)
                .attr('data-span-ms', '')
                .children(`${ms(span.durationMs)} ms`),
            )
        }),
      )
  },
)

/** The list's filters: the status a trace is in, and the operation it started from; both are the address bar's. */
const filterBar = TracesDef.fragment(
  (
    h,
    options: {
      readonly status: TraceStatus
      readonly operation: string
      readonly traces: ReadonlyArray<TraceSummary>
    },
  ) =>
    h.div
      .attr('id', 'traces-filters')
      .class(styles.bar)
      .children(
        h.label
          .class(styles.field)
          .attr('for', 'traces-status')
          .children(
            'Show',
            h.select
              .attr('id', 'traces-status')
              .class(styles.input)
              .value(options.status)
              .on('change', ({ value }) => TracesMessage.ChoseStatus({ status: value === 'error' ? 'error' : 'all' }))
              .children(
                h.option
                  .attr('value', 'all')
                  .selected(options.status === 'all')
                  .children('All traces'),
                h.option
                  .attr('value', 'error')
                  .selected(options.status === 'error')
                  .children('Failed only'),
              ),
          ),
        h.label
          .class(styles.field)
          .attr('for', 'traces-operation')
          .children(
            'Operation',
            h.select
              .attr('id', 'traces-operation')
              .class(styles.input)
              .value(options.operation)
              .on('change', ({ value }) => TracesMessage.ChoseOperation({ operation: value }))
              .children(
                h.option
                  .attr('value', '')
                  .selected(options.operation === '')
                  .children('All operations'),
                ...operationChoices(options.traces, options.operation).map(operation =>
                  h.option
                    .attr('value', operation)
                    .selected(operation === options.operation)
                    .children(operation),
                ),
              ),
          ),
      ),
)

const traceDetail = TracesDef.fragment((h, options: { readonly trace: TraceDetail; readonly folded: ReadonlyArray<string> }) => {
  const trace = options.trace
  return h.div
    .attr('id', 'trace-detail')
    .class(styles.section)
    .children(
      h.div.class(styles.bar).children(
        h.h3.class(styles.heading).children(`${trace.name} · ${ms(trace.durationMs)} ms`),
        // A deep trace is one click from the branch it was opened for; a shallow one has nothing to fold.
        ...(slowestBranches(trace.tree).length === 0
          ? []
          : [
              Button(h, { props: { type: 'button' }, onPress: TracesMessage.ToggledFolds() })
                .attr('id', 'trace-fold-branches')
                .class(buttonClasses.secondarySm)
                .children(branchesFolded(trace.tree, options.folded) ? 'Open every span' : 'Fold branches'),
            ]),
        Button(h, { props: { type: 'button' }, onPress: TracesMessage.Closed() })
          .attr('id', 'trace-back')
          .class(buttonClasses.secondarySm)
          .children('Back'),
      ),
      h.p
        .class(styles.meta)
        .children(
          [
            spans(trace.spans),
            trace.errors === 0 ? '' : `${trace.errors} failed`,
            trace.runId === null ? '' : `run ${trace.runId}`,
            trace.planIdentity === null ? '' : `plan ${trace.planIdentity}`,
          ]
            .filter(part => part !== '')
            .join(' · '),
        ),
      waterfall(h, { id: 'trace-spans', tree: trace.tree, total: trace.durationMs, folded: options.folded }),
    )
})

const inspectionView = TracesDef.fragment((h, inspection: RunInspection) =>
  h.div
    .attr('id', 'run-inspection')
    .class(styles.section)
    .children(
      h.div.class(styles.bar).children(
        h.h3
          .class(styles.heading)
          .children(`${inspection.run.kind} · ${inspection.run.state}${inspection.duration === null ? '' : ` · ${inspection.duration}`}`),
        Button(h, { props: { type: 'button' }, onPress: TracesMessage.Closed() })
          .attr('id', 'inspection-back')
          .class(buttonClasses.secondarySm)
          .children('Back'),
      ),
      h.p.class(classes(styles.meta, truncate)).children(`run ${inspection.run.runId}${inspection.run.reason === null ? '' : ` · ${inspection.run.reason}`}`),
      h.h3.class(styles.heading).children('Timeline'),
      inspection.timeline.length === 0
        ? h.p.class(settingsNote).children('No journal entries.')
        : h.ol
            .attr('id', 'inspection-timeline')
            .class(styles.lines)
            .children(...inspection.timeline.map((entry, index) => h.li.key(`${index}`).children(inspectionLine(entry)))),
      h.h3.class(styles.heading).children('Spans'),
      ...(inspection.traces.length === 0
        ? [h.p.class(settingsNote).children('No stored trace touched this run: tracing was off while it ran.')]
        : inspection.traces.map((trace, index) => waterfall(h, { id: `inspection-spans-${index}`, tree: trace.tree, total: trace.durationMs, folded: [] }))),
      h.h3.class(styles.heading).children('Decisions'),
      inspection.decisions.length === 0
        ? h.p.class(settingsNote).children('No guard verdict recorded for these calls.')
        : h.ul
            .attr('id', 'inspection-decisions')
            .class(styles.lines)
            .children(
              ...inspection.decisions.map(entry =>
                h.li
                  .key(`${entry.sequence}`)
                  .children(
                    `${entry.verdict._tag} by ${entry.contribution} on ${entry.operationId}${'reason' in entry.verdict ? `: ${entry.verdict.reason}` : ''}`,
                  ),
              ),
            ),
      h.h3.class(styles.heading).children('Usage'),
      inspection.usage === null || inspection.usage.length === 0
        ? h.p.class(settingsNote).children('No usage recorded in the run thread.')
        : h.ul
            .attr('id', 'inspection-usage')
            .class(styles.lines)
            .children(
              ...inspection.usage.map(group =>
                h.li
                  .key(group.key ?? 'none')
                  .children(
                    `${group.key ?? 'unknown'} · ${group.calls} calls · ${group.inputTokens + group.outputTokens} tokens · $${(group.costMicros / 1_000_000).toFixed(4)}`,
                  ),
              ),
            ),
      ...inspection.missing.map(missing => h.p.class(settingsNote).children(`Not joined: ${missing}`)),
    ),
)

export const TracesNoDeps = TracesDef.make({
  init: $ => {
    // A link may name the trace it wants open, and the filters it wants the list narrowed to: both load with the list.
    const opened = PageUrl.read().trace
    const filters = urlFilters()
    return $.set({
      available: 'loading',
      traces: [],
      selected: null,
      inspection: null,
      runId: '',
      busy: opened !== '',
      error: '',
      status: filters.status,
      operation: filters.operation,
      folded: [],
    }).run(LoadTraces.make(), ...(opened === '' ? [] : [OpenTrace.make({ traceId: opened })]))
  },
  update: {
    Refresh: $ => $.run(LoadTraces.make()),
    StartThread: $ => $.emit(TracesEvents.RequestedNewThread()),
    Loaded: ($, { traces }) => $.evolve({ available: 'on', traces, busy: false, error: '' }),
    Off: $ => $.evolve({ available: 'off', busy: false }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    Opened: ($, { traceId }) => {
      PageUrl.write({ trace: traceId === '' ? null : traceId }, 'push')
      return $.evolve({ busy: true, error: '' }).run(OpenTrace.make({ traceId }))
    },
    OpenedByUrl: ($, { traceId }) => {
      const filters = urlFilters()
      return traceId === ''
        ? $.evolve({ selected: null, inspection: null, busy: false, status: filters.status, operation: filters.operation, folded: [] })
        : $.evolve({ busy: true, error: '', status: filters.status, operation: filters.operation }).run(OpenTrace.make({ traceId }))
    },
    ChoseStatus: ($, { status }) => {
      writeFilters(status, $.model.operation)
      return $.evolve({ status })
    },
    ChoseOperation: ($, { operation }) => {
      writeFilters($.model.status, operation)
      return $.evolve({ operation })
    },
    ClearedFilters: $ => {
      writeFilters('all', '')
      return $.evolve({ status: 'all', operation: '' })
    },
    ToggledFold: ($, { spanId }) =>
      $.evolve({
        folded: $.model.folded.includes(spanId) ? $.model.folded.filter(id => id !== spanId) : [...$.model.folded, spanId],
      }),
    ToggledFolds: $ => {
      const tree = $.model.selected?.tree ?? []
      const branches = slowestBranches(tree)
      return $.evolve({ folded: branchesFolded(tree, $.model.folded) ? [] : branches })
    },
    ReceivedTrace: ($, { trace }) => $.evolve({ busy: false, selected: trace, inspection: null, folded: [] }),
    RunTyped: ($, { value }) => $.evolve({ runId: value }),
    Inspected: $ =>
      $.model.runId.trim() === ''
        ? $.evolve({ error: 'Paste a run id (from `mao runs list` or the run card) to inspect it.' })
        : $.evolve({ busy: true, error: '' }).run(InspectRun.make({ runId: $.model.runId.trim() })),
    ReceivedInspection: ($, { inspection }) => $.evolve({ busy: false, inspection, selected: null }),
    Closed: $ => {
      PageUrl.write({ trace: null }, 'replace')
      return $.evolve({ selected: null, inspection: null }).run(LoadTraces.make())
    },
    TurnedOn: $ => $.evolve({ busy: true, error: '' }).run(TurnOnTracing.make()),
  },
  subscriptions: () => [
    // A trace's waterfall is a place a link can name, so Back and Forward are that choice again.
    Subscription.make(
      'traceUrl',
      typeof window === 'undefined'
        ? Stream.empty
        : Stream.fromEventListener<PopStateEvent>(window, 'popstate').pipe(Stream.map(() => TracesMessage.OpenedByUrl({ traceId: PageUrl.read().trace }))),
    ),
  ],
  view: (h, model) => {
    const filtered = filteredTraces(model.traces, model.status, model.operation)
    const body = (() => {
      if (model.available === 'off')
        return [
          h.p.attr('id', 'traces-off').class(settingsNote).children('Tracing is off: no span is recorded until it is on (each call then costs a little more).'),
          Button(h, { props: { type: 'button' }, onPress: TracesMessage.TurnedOn() })
            .attr('id', 'traces-on')
            .class(buttonClasses.primarySm)
            .children('Turn tracing on'),
        ]
      if (model.selected !== null) return [traceDetail(h, { trace: model.selected, folded: model.folded })]
      if (model.inspection !== null) return [inspectionView(h, model.inspection)]
      return [
        h.div
          .attr('id', 'inspect-form')
          .class(styles.bar)
          .children(
            h.label
              .class(styles.field)
              .attr('for', 'inspect-run')
              .children(
                'Run id',
                h.input
                  .attr('id', 'inspect-run')
                  .class(styles.input)
                  .attr('type', 'text')
                  .value(model.runId)
                  .on('input', ({ value }) => TracesMessage.RunTyped({ value })),
              ),
            Button(h, { props: { type: 'button' }, onPress: TracesMessage.Inspected() })
              .attr('id', 'inspect-go')
              .class(buttonClasses.primarySm)
              .children('Inspect run'),
            Button(h, { props: { type: 'button' }, onPress: TracesMessage.Refresh() })
              .attr('id', 'traces-refresh')
              .class(buttonClasses.secondarySm)
              .children('Refresh'),
          ),
        model.traces.length === 0
          ? h.div.attr('id', 'traces-empty-block').children(
              h.p
                .attr('id', 'traces-empty')
                .class(settingsNote)
                .children(model.available === 'loading' ? 'Loading traces…' : 'No stored traces yet: run something.'),
              // The list is empty: one thread is what puts a trace in it.
              ...(model.available === 'loading'
                ? []
                : [
                    Button(h, { props: { type: 'button' }, onPress: TracesMessage.StartThread() })
                      .attr('id', 'traces-start-thread')
                      .class(buttonClasses.primarySm)
                      .children('Start a thread'),
                  ]),
            )
          : filtered.length === 0
            ? h.div
                .attr('id', 'traces-no-match-block')
                .class(styles.bar)
                .children(
                  h.p.attr('id', 'traces-no-match').class(settingsNote).children('No stored trace matches these filters.'),
                  // A filter that matches nothing is one click from every trace: never a dead end.
                  Button(h, { props: { type: 'button' }, onPress: TracesMessage.ClearedFilters() })
                    .attr('id', 'traces-clear-filters')
                    .class(buttonClasses.secondarySm)
                    .children('Clear filters'),
                )
            : h.ul
                .attr('id', 'traces-list')
                .class(styles.list)
                .children(...filtered.map(trace => traceRow(h, trace))),
        ...(model.traces.length === 0 ? [] : [filterBar(h, { status: model.status, operation: model.operation, traces: model.traces })]),
      ]
    })()
    return h.section
      .attr('id', 'traces')
      .class(settingsPanel)
      .children(
        ...body,
        model.error === '' ? h.p.attr('id', 'traces-error') : h.p.attrs({ id: 'traces-error', role: 'alert' }).class(inlineError).children(model.error),
      )
  },
})

/** Traces on Effect UI: its Commands read and inspect through the page's connection, provided by the island at mount. */
export const Traces = TracesNoDeps.pipe(Component.provide([LoadTraces.layer, OpenTrace.layer, InspectRun.layer, TurnOnTracing.layer]))
