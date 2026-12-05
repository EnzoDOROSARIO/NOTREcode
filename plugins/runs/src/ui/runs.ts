import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, phoneTargets, srOnly } from '@maocode/web-plugin/design'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { explainError } from '@maocode/web-plugin/errors'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { Effect, Schema, Stream } from 'effect'
import { RunSummary, runsList } from '../contracts.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * The Runs panel (`plans/work/plugin-ui.md` §4, chunk G): the runs `runs.list` holds, newest first, one row each with
 * its state, its kind, its thread and how long it took, and Enter on a row opening that run's stored trace in
 * Settings › Traces. Until now a run was inspected only by pasting its id into the Traces inspector.
 *
 * An Effect UI island (`effect-ui/island.ts`): it reads through the page's connection and the shell gives it a palette
 * row and a panel kind from the plugin's own `ui-metadata.ts` (`contributeUi`), never a line in `apps/web`.
 *
 * The trace is looked up by operation id through `invokeById` and decoded with the two fields this view needs, so the
 * tracing plugin stays an optional peer: without it `traces.list` is unexposed and the panel says tracing is off
 * instead of failing. The panel navigates with the island's one upward event (`IslandEvents.OpenPanel`) and the trace
 * URL key (`trace`, `apps/web/src/web/url-state.ts`), never through `location`: the shell owns the address bar.
 *
 * One read keeps its reason and adds one step (golden rule 4): a list the kernel could not resolve or refused says the
 * runs plugin is off and prints the command that turns it back on, any other failure points at Refresh, and a trace
 * that failed to open names its run so `mao runs show <id>` reads it without the row.
 *
 * Live narrows the read to the runs nothing has finished yet (`running`, `parked`): what other agents are doing right
 * now. Like Linear's view filter chips, it is one instance's own state, so a Live panel beside an All one stays apart.
 * The filter and the Live choice are this panel's URL state (`p.runs.<panel>.q`, `.show`): a link, a reload and Back
 * land on the same list.
 */

/** The run's newest stored trace, if the tracing plugin kept one: the `trace` URL key the traces view opens. */
const TracesOfRun = Schema.Struct({ traces: Schema.Array(Schema.Struct({ traceId: Schema.String })) })

/** How many runs one read asks for: the newest that fit a panel without scrolling for minutes. */
const runLimit = 50

/** The states a run is live in: `parked` is `waitingApproval` or `paused`, the two nothing drives on its own. */
const liveStates = ['running', 'parked'] as const

const shows = [
  { value: 'all', label: 'All' },
  { value: 'live', label: 'Live' },
]

const Show = Schema.Literals(['all', 'live'])

/** This panel's shareable state: the filter and the All or Live choice. */
export const runsUrl = PanelUrl.make({ plugin: 'runs', fields: { q: Schema.String, show: Show }, defaults: { q: '', show: 'all' } })

/** The server answers an operation no loaded plugin serves like an unexposed one, so the tracing plugin is simply off. */
const tracingOff = ({ tag, message }: { tag: string; message: string }) =>
  tag === 'ResolutionError' || (tag === 'OperationDenied' && message.includes('traces.list'))

/** The one command that loads the runs plugin again: its own read is what the list failed to reach. */
const runsOff = 'the runs plugin is off: turn it on with `mao plugins enable runs`'

/**
 * What a failed list offers next: the turn-on command when the kernel could not resolve or refused `runs.list`, the
 * panel's own Refresh button for a read that merely failed. Never the reason alone (golden rule 4).
 */
const listStep = ({ tag, message }: { tag: string; message: string }): string =>
  tag === 'ResolutionError' || (tag === 'OperationDenied' && message.includes('runs.list')) ? runsOff : 'Refresh to try again'

/** A trace that failed to open still names its run, so the run is read on the CLI without the panel's row in hand. */
const traceStep = (runId: string): string => `read the run with \`mao runs show ${runId === '' ? '<id>' : runId}\``

export const RunsMessage = UiSchema.TaggedEnum({
  Loaded: { rows: Schema.Array(RunSummary) },
  Failed: { message: Schema.String, tag: Schema.String },
  TypedQuery: { value: Schema.String },
  ClickedOpen: { runId: Schema.String },
  /** The run has a stored trace: the shell opens it in Settings › Traces. */
  OpenedTrace: { traceId: Schema.String },
  /** Tracing was off while the run ran, or the store dropped that trace. */
  TraceAbsent: { runId: Schema.String },
  TraceFailed: { message: Schema.String, tag: Schema.String },
  Refreshed: {},
  PickedShow: { live: Schema.Boolean },
  /** This panel's URL state, as it opened or as Back and Forward left it. */
  ReadUrl: { q: Schema.String, show: Show },
})

/** `runs.list`: every run this installation holds, most recently updated first; only the live ones with `live`. */
export class LoadRuns extends Command.Service<LoadRuns>()('runs-island/LoadRuns', {
  args: { live: Schema.Boolean },
  success: RunsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ live }: { readonly live: boolean }) =>
        client.invoke(runsList, live ? { limit: runLimit, states: [...liveStates] } : { limit: runLimit }).pipe(
          Effect.match({
            onSuccess: rows => RunsMessage.Loaded({ rows }),
            onFailure: error => {
              const explained = explainError(error)
              return RunsMessage.Failed({ message: explained.text, tag: explained.tag })
            },
          }),
        )
    }),
  )
}

/** The trace a run recorded: a run holds several spans but one stored trace per top-level call, newest first. */
export class LoadRunTrace extends Command.Service<LoadRunTrace>()('runs-island/LoadRunTrace', {
  args: { runId: Schema.String },
  success: RunsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ runId }: { readonly runId: string }) =>
        client.invokeById('traces.list', { runId, limit: 1 }).pipe(
          Effect.flatMap(value => Schema.decodeUnknownEffect(TracesOfRun)(value)),
          Effect.match({
            onSuccess: result =>
              result.traces[0] === undefined ? RunsMessage.TraceAbsent({ runId }) : RunsMessage.OpenedTrace({ traceId: result.traces[0].traceId }),
            onFailure: error => {
              const explained = explainError(error)
              return RunsMessage.TraceFailed({ message: explained.text, tag: explained.tag })
            },
          }),
        )
    }),
  )
}

const styles = {
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ fontWeight: 'medium', fontSize: 'sm', fontFamily: 'mono', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  reason: css.class({ margin: 0, color: 'danger-ink', fontSize: 'sm', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
}

const RunsModel = Schema.Struct({
  rows: Schema.Array(RunSummary),
  /** The filter the field holds: what narrows the list, kept in this instance alone. */
  query: Schema.String,
  /** Live: only the running and parked runs, read again from the server; this instance's own choice. */
  live: Schema.Boolean,
  notice: Schema.String,
  /** The failure exactly as the operation described it, and the one step that follows it. */
  error: Schema.String,
  step: Schema.String,
  /** The run whose trace is being opened: a trace that fails still names it. */
  opening: Schema.String,
  busy: Schema.Boolean,
})

type RunsModel = typeof RunsModel.Type
type RunRow = typeof RunSummary.Type

const RunsDef = Html.component({ name: 'Runs', model: RunsModel, message: RunsMessage, events: IslandEvents })

/** `2026-11-29 14:02` in UTC: when the run last moved, the same in every reader's browser. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** What the row says under its id: the state and kind, the thread it drives, how long it took, when it last moved. */
const facts = (row: RunRow): string => {
  const parts: Array<string> = [row.state, row.kind]
  if (row.threadId !== null) parts.push(`thread ${row.threadId.slice(0, 8)}`)
  parts.push(TextKit.duration({ millis: row.updatedAt - row.createdAt }))
  parts.push(`updated ${moment(row.updatedAt)}`)
  return parts.join(' · ')
}

/** What a waiting or parked run waits for: the decision or the timer the row would otherwise hide. */
const waitingFor = (row: RunRow): string | undefined => {
  if (row.pendingApproval !== null) return `Waiting for approval: ${row.pendingApproval.reason}`
  if (row.pendingWait === null) return undefined
  const until = row.pendingWait.until === null ? '' : ` until ${moment(row.pendingWait.until)}`
  return row.pendingWait.kind === 'child' ? `Waiting for child run ${row.pendingWait.event ?? ''}` : `Waiting for ${row.pendingWait.kind}${until}`
}

/** The rows the filter leaves: a run matches on its id, kind, state or thread, so a pasted id finds its run. */
const visible = (model: RunsModel): ReadonlyArray<RunRow> => {
  const query = model.query.trim().toLowerCase()
  if (query === '') return model.rows
  return model.rows.filter(row => `${row.runId} ${row.kind} ${row.state} ${row.threadId ?? ''}`.toLowerCase().includes(query))
}

/** One run: its id and facts, why it failed or what it waits for, and the one action that inspects its trace. */
const rowView = RunsDef.fragment((h, model: RunsModel, row: RunRow) =>
  h.li
    .key(row.runId)
    .attr('data-run', row.runId)
    .class(styles.row)
    .children(
      h.div.class(styles.head).children(h.span.class(styles.title).children(row.runId), h.span.class(styles.facts).children(facts(row))),
      row.reason === null ? [] : h.p.class(styles.reason).children(row.reason),
      waitingFor(row) === undefined ? [] : h.p.class(panelClasses.note).children(waitingFor(row) ?? ''),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: RunsMessage.ClickedOpen({ runId: row.runId }) })
          .attr('data-run-open', row.runId)
          .attr('aria-label', `Open the trace of run ${row.runId}`)
          .class(buttonClasses.secondarySm)
          // Enter is handled here, with the button's own native activation cancelled, so a keyboard and a click open
          // the run once, never twice.
          .on('keydown', ({ key }) => (key === 'Enter' ? RunsMessage.ClickedOpen({ runId: row.runId }) : undefined), { preventDefault: true })
          .children('Open trace'),
      ),
    ),
)

export const RunsNoDeps = RunsDef.make({
  init: $ =>
    $.set({ rows: [], query: '', live: false, notice: '', error: '', step: '', opening: '', busy: false }).run(
      LoadRuns.make({ live: false }),
      runsUrl.load(values => RunsMessage.ReadUrl(values)),
    ),
  update: {
    Loaded: ($, { rows }) => $.evolve({ rows, busy: false, error: '', step: '' }),
    Failed: ($, { message, tag }) => {
      const step = listStep({ message, tag })
      return $.evolve({ busy: false, error: step === runsOff ? (message.split(' — ')[0] ?? message) : message, step })
    },
    TypedQuery: ($, { value }) => $.evolve({ query: value }).run(runsUrl.save({ q: value })),
    ReadUrl: ($, { q, show }) => {
      const live = show === 'live'
      const next = $.evolve({ query: q, live })
      return live === $.model.live ? next : next.evolve({ busy: true, error: '', step: '' }).run(LoadRuns.make({ live }))
    },
    ClickedOpen: ($, { runId }) => $.evolve({ busy: true, notice: '', error: '', step: '', opening: runId }).run(LoadRunTrace.make({ runId })),
    OpenedTrace: ($, { traceId }) => $.evolve({ busy: false, notice: '' }).emit(IslandEvents.OpenPanel({ kind: 'traces', params: { trace: traceId } })),
    TraceAbsent: ($, { runId }) =>
      $.evolve({
        busy: false,
        notice: `Tracing was off while this run ran: Settings › Traces turns it on, and runs after that keep their span. (Run ${runId}.)`,
      }),
    TraceFailed: ($, { message, tag }) =>
      tracingOff({ message, tag })
        ? $.evolve({
            busy: false,
            notice: `Tracing was off while this run ran: Settings › Traces turns it on, and runs after that keep their span. (Run ${$.model.opening}.)`,
          })
        : $.evolve({ busy: false, error: message, step: traceStep($.model.opening) }),
    Refreshed: $ => $.evolve({ busy: true, error: '', step: '' }).run(LoadRuns.make({ live: $.model.live })),
    PickedShow: ($, { live }) =>
      $.evolve({ live, busy: true, error: '', step: '' }).run(runsUrl.save({ show: live ? 'live' : 'all' }, 'push'), LoadRuns.make({ live })),
  },
  subscriptions: () => [Subscription.make('runsUrl', runsUrl.changes.pipe(Stream.map(values => RunsMessage.ReadUrl(values))))],
  view: (h, model) => {
    const rows = visible(model)
    const filtered = model.query.trim() !== ''
    return (
      h.section
        .attr('id', 'runs-panel')
        .attr('data-panel-page', '')
        .attr('aria-busy', String(model.busy))
        // The filter field is a bare `<input>` a browser draws 32 px tall: the phone rule lifts it to the 44 px target.
        .class(classes(panelClasses.page, phoneTargets))
        .children(
          PanelParts.header(h, {
            title: 'Runs',
            count: model.error === '' ? model.rows.length : undefined,
            subtitle: 'Every durable run of this installation: turns, jobs and workflows, with their state and trace.',
            actions: [
              Button(h, { props: { type: 'button', disabled: model.busy }, onPress: RunsMessage.Refreshed() })
                .attr('data-runs-refresh', '')
                .class(buttonClasses.secondarySm)
                .children('Refresh'),
            ],
          }),
          model.error === ''
            ? h.p.attr('id', 'runs-error').attr('data-runs-error', '')
            : h.div
                .attr('id', 'runs-error')
                .attr('data-runs-error', '')
                .children(PanelParts.error(h, { message: model.step === '' ? model.error : `${model.error} — ${model.step}` })),
          model.notice === ''
            ? []
            : h.p.attr('id', 'runs-notice').attr('data-runs-notice', '').attr('role', 'status').class(panelClasses.notice).children(model.notice),
          h.label.class(panelClasses.toolbar).children(
            h.span.class(srOnly).children('Filter runs'),
            h.input
              .class(panelClasses.search)
              .attr('id', 'runs-filter')
              .attr('data-runs-filter', '')
              .attr('type', 'search')
              .attr('aria-label', 'Filter runs')
              .attr('placeholder', 'run id, kind, state or thread')
              .value(model.query)
              .on('input', ({ value }) => RunsMessage.TypedQuery({ value })),
          ),
          h.div.class(panelClasses.toolbar).children(
            PanelParts.segmented(h, {
              label: 'Show',
              value: model.live ? 'live' : 'all',
              options: shows,
              onPick: value => RunsMessage.PickedShow({ live: value === 'live' }),
              marker: 'data-runs-show',
            }),
          ),
          filtered ? h.p.class(panelClasses.note).children(`${rows.length} of ${model.rows.length} runs match “${model.query.trim()}”.`) : [],
          rows.length === 0
            ? model.error === ''
              ? // An empty list and an empty filter read differently: the recovery is clearing it, not starting a run.
                filtered
                ? h.div.attr('data-runs-empty', '').children(
                    PanelParts.empty(h, {
                      icon: panelIcons.search,
                      title: `No run matches “${model.query.trim()}”`,
                      text: 'Clear the filter to see them all.',
                    }),
                  )
                : model.live
                  ? h.div.attr('data-runs-empty', '').children(
                      PanelParts.empty(h, {
                        icon: panelIcons.bolt,
                        title: 'Nothing is running',
                        action: { label: 'Show all runs', onPress: RunsMessage.PickedShow({ live: false }) },
                      }),
                    )
                  : h.div.attr('data-runs-empty', '').children(
                      PanelParts.empty(h, {
                        icon: panelIcons.bolt,
                        title: 'No run recorded yet',
                        text: 'A turn in a thread, or any durable job, starts one, and it appears here.',
                      }),
                    )
              : []
            : h.ul
                .attr('id', 'runs-list')
                .attr('data-runs-list', '')
                .class(panelClasses.list)
                .children(...rows.map(row => rowView(h, model, row))),
        )
    )
  },
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const RunsEvents = IslandEvents

/** Runs on Effect UI: its two reads and its navigation all run through the page's connection. */
export const Runs = RunsNoDeps.pipe(Component.provide([LoadRuns.layer, LoadRunTrace.layer]))

export default { component: Runs, events: RunsEvents } satisfies IslandModule
