import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { agentEvents, agentInterrupt, isAgentProgress } from '@maocode/agent-loop/contracts'
import { agentChildren } from '@maocode/delegation/contracts'
import { processesList, processesStop } from '@maocode/processes/contracts'
import { runsGet } from '@maocode/runs/contracts'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { Clock, Effect, Layer, Option, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, srOnly, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { Format } from '../format.ts'
import { iconMasks } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { stackCard, stackIcons } from './stack-styles.ts'

/**
 * DSH's live work above the composer, the top of its stack. While a turn runs, the Working row: what the turn does now
 * (the running tool call or command, from `agent.events`), how long it has run, and Open in Runs; it unfolds into the
 * steps so far. Below it, the background jobs this thread started that still run (`processes.list`) and the subagents it
 * delegated to that still work (`agent.children`), one quiet row per kind that opens in place: each job with its
 * command, how long it has run and Stop (`processes.stop`), each subagent with its state, Open (its own thread in a
 * tab) and Stop (`agent.interrupt`). Stop asks the page dialog first. Jobs and subagents are read when the thread opens,
 * when a turn finishes and every 15 seconds while something runs; nothing running draws nothing.
 */

const Job = Schema.Struct({ name: Schema.String, command: Schema.String, startedAt: Schema.Number })
const Subagent = Schema.Struct({ threadId: Schema.String, runId: Schema.String, title: Schema.String, state: Schema.String })

const Live = Schema.Struct({ jobs: Schema.Array(Job), subagents: Schema.Array(Subagent) })
type Live = typeof Live.Type

const Kind = Schema.Literals(['processes', 'subagents'])
type Kind = typeof Kind.Type

/** `runId` and `busy` are the thread view's: the turn that runs now, if one does. */
const LiveWorkProps = Schema.Struct({ threadId: Schema.String, runId: Schema.String, busy: Schema.Boolean })

const StepStatus = Schema.Literals(['running', 'approval', 'done', 'failed'])

/** One tool call of the running turn, timed by this page's clock when its event arrived. */
const Step = Schema.Struct({
  callId: Schema.String,
  tool: Schema.String,
  detail: Schema.String,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  status: StepStatus,
})
type Step = typeof Step.Type

export const LiveWorkMessage = UiSchema.TaggedEnum({
  Loaded: { live: Live, now: Schema.Number },
  /** The running turn's start (`runs.get`), the clock its duration is measured from. */
  TurnStarted: { runId: Schema.String, startedAt: Schema.Number },
  Called: { runId: Schema.String, callId: Schema.String, tool: Schema.String, detail: Schema.String, at: Schema.Number },
  Finished: { runId: Schema.String, callId: Schema.String, failed: Schema.Boolean, at: Schema.Number },
  Parked: { runId: Schema.String, callId: Schema.String },
  /** Once a second while the turn runs: the durations move. */
  Ticked: { now: Schema.Number },
  ToggledWorking: {},
  PressedRuns: {},
  Refresh: {},
  Toggled: { kind: Kind },
  PressedOpen: { threadId: Schema.String },
  PressedStopJob: { name: Schema.String },
  PressedStopSubagent: { runId: Schema.String, title: Schema.String },
  Stopped: {},
  Failed: { message: Schema.String },
})

export const LiveWorkEvents = UiSchema.TaggedEnum({ Open: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.String) } })

const LiveWorkModel = Schema.Struct({
  ...Live.fields,
  /** When the list was read: the jobs' "running for" is measured from it, so the view reads no clock. */
  now: Schema.Number,
  open: Schema.Array(Kind),
  error: Schema.String,
  /** The running turn as this page saw it: its start and the tool calls so far. */
  turn: Schema.Struct({ runId: Schema.String, startedAt: Schema.Number, steps: Schema.Array(Step) }),
  /** The Working row is unfolded into its steps. */
  working: Schema.Boolean,
})

const settled = ['completed', 'failed', 'cancelled']

export class LoadLiveWork extends Command.Service<LoadLiveWork>()('live-work/LoadLiveWork', {
  args: { threadId: Schema.String },
  success: LiveWorkMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId }) =>
        Effect.all(
          [
            client.invoke(processesList, { thread: threadId }).pipe(
              Effect.map(processes =>
                processes
                  .filter(process => process.status === 'running')
                  .map(process => ({ name: process.name, command: process.command, startedAt: process.startedAt })),
              ),
              Effect.orElseSucceed((): ReadonlyArray<typeof Job.Type> => []),
            ),
            client.invoke(agentChildren, { threadId }).pipe(
              Effect.map(children =>
                children
                  .filter(child => !settled.includes(child.state))
                  .map(child => ({ threadId: child.threadId, runId: child.runId, title: child.title, state: child.state })),
              ),
              Effect.orElseSucceed((): ReadonlyArray<typeof Subagent.Type> => []),
            ),
            Clock.currentTimeMillis,
          ],
          { concurrency: 'unbounded' },
        ).pipe(Effect.map(([jobs, subagents, now]) => LiveWorkMessage.Loaded({ live: { jobs, subagents }, now })))
    }),
  )
}

/** Stops a job or a subagent once a person said yes in the page dialog; a no stops nothing. */
export class StopLive extends Command.Service<StopLive>()('live-work/StopLive', {
  args: {
    target: Schema.Union([
      Schema.TaggedStruct('Job', { name: Schema.String }),
      Schema.TaggedStruct('Subagent', { runId: Schema.String, title: Schema.String }),
    ]),
  },
  success: LiveWorkMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const dialogs = yield* PageDialog
      return ({ target }) => {
        const question =
          target._tag === 'Job'
            ? {
                plugin: 'processes',
                title: 'Stop this background job?',
                body: `${target.name}: its process group is stopped; its log stays.`,
                confirmLabel: 'Stop job',
              }
            : {
                plugin: 'delegation',
                title: 'Stop this subagent?',
                body: `${target.title}: its turn is interrupted; its thread stays.`,
                confirmLabel: 'Stop subagent',
              }
        const stop: Effect.Effect<void, unknown> =
          target._tag === 'Job'
            ? Effect.asVoid(client.invoke(processesStop, { name: target.name }))
            : Effect.asVoid(client.invoke(agentInterrupt, { runId: target.runId, reason: 'stopped from the composer dock' }))
        return askPerson<typeof LiveWorkMessage.Type | 'yes'>(dialogs, {
          ...question,
          tone: 'danger',
          yes: 'yes',
          no: LiveWorkMessage.Refresh(),
          busy: message => LiveWorkMessage.Failed({ message }),
        }).pipe(
          Effect.flatMap(answer =>
            answer === 'yes'
              ? stop.pipe(
                  Effect.as(LiveWorkMessage.Stopped()),
                  Effect.catch(error => Effect.succeed(LiveWorkMessage.Failed({ message: `Could not stop it: ${describeError(error)}` }))),
                )
              : Effect.succeed(answer),
          ),
        )
      }
    }),
  )
}

/** A shell call's input: its command line is what DSH shows. */
const ShellInput = Schema.Union([Schema.Struct({ command: Schema.NonEmptyString }), Schema.Struct({ cmd: Schema.NonEmptyString })])
const decodeShell = Schema.decodeUnknownOption(ShellInput)

/** A shell call's own command line; any other call reads as its tool and its arguments in one line. */
const detailOf = (operationId: string, input: Schema.Json): string =>
  Option.match(decodeShell(input), {
    onSome: shell => ('command' in shell ? shell.command : shell.cmd),
    onNone: () => `${Format.toolLabel(operationId)} ${Format.summarizeInput(input, 160)}`.trim(),
  })

/**
 * The running turn's start (`runs.get`; the page's clock when the run cannot be read): its duration is measured from it,
 * also after a reload.
 */
const readTurn = ([runId]: readonly [string]) =>
  Stream.fromEffect(
    KernelClient.use(client => client.invoke(runsGet, { runId })).pipe(
      Effect.map(run => run.createdAt),
      Effect.catch(() => Clock.currentTimeMillis),
      Effect.map(startedAt => LiveWorkMessage.TurnStarted({ runId, startedAt })),
    ),
  )

/**
 * The thread's tool calls as `agent.events` reports them, each stamped with this page's clock. Watched for as long as the
 * thread is open, as the timeline watches it, so a turn's first call is seen before the panel learns the turn's run.
 */
const watchCalls = ([threadId]: readonly [string]) =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, { threadId })))).pipe(
    Stream.filter(isAgentProgress),
    Stream.mapEffect(delivery =>
      Effect.map(Clock.currentTimeMillis, at => {
        const event = delivery.event
        const runId = event.runId
        if (event._tag === 'ToolCalled')
          return LiveWorkMessage.Called({ runId, callId: event.callId, tool: event.operationId, detail: detailOf(event.operationId, event.input), at })
        if (event._tag === 'ToolFinished') return LiveWorkMessage.Finished({ runId, callId: event.callId, failed: event.isError, at })
        if (event._tag === 'ApprovalNeeded') return LiveWorkMessage.Parked({ runId, callId: event.callId })
        return null
      }),
    ),
    Stream.filter(message => message !== null),
    Stream.catch(() => Stream.empty),
  )

const ticks = Stream.tick('1 second').pipe(Stream.mapEffect(() => Effect.map(Clock.currentTimeMillis, now => LiveWorkMessage.Ticked({ now }))))

/** The call the turn is in now, else the last one it made; none before its first call. */
const currentStep = (steps: ReadonlyArray<Step>): Step | undefined =>
  steps.findLast(step => step.status === 'running' || step.status === 'approval') ?? steps.at(-1)

/** A call's steps with one of them changed: a step from another run or an unknown call changes nothing. */
const withStep = (steps: ReadonlyArray<Step>, callId: string, change: (step: Step) => Step) => steps.map(step => (step.callId === callId ? change(step) : step))

/** A finished turn, or a quarter minute while something runs: a job or a subagent ends on its own clock. */
const refreshes = (input: readonly [string, boolean]) =>
  Stream.merge(
    Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, { threadId: input[0] })))).pipe(
      Stream.filter(delivery => isAgentProgress(delivery) && delivery.event._tag === 'TurnFinished'),
      Stream.catch(() => Stream.empty),
    ),
    input[1] ? Stream.tick('15 seconds') : Stream.empty,
  ).pipe(Stream.map(() => LiveWorkMessage.Refresh()))

const control = css.class({
  flex: 'none',
  minHeight: '28px',
  paddingInline: 1,
  border: 0,
  borderRadius: 'sm',
  backgroundColor: 'transparent',
  color: 'fg-subtle',
  font: 'inherit',
  fontSize: 'xs',
  cursor: 'pointer',
  _hover: { backgroundColor: 'bg-hover', color: 'fg' },
})

const styles = {
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '32px',
    paddingInline: 1.5,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    // The disclosure mark, drawn: the row's text stays its words.
    '&::after': { content: '"▸"', marginLeft: 'auto', paddingLeft: 1, fontSize: 'xs', color: 'fg-subtle' },
    '&[aria-expanded="true"]::after': { content: '"▾"' },
  }),
  dot: css.class({ flex: 'none', width: '7px', height: '7px', borderRadius: 'round', backgroundColor: 'accent', animation: 'pulse 1.4s ease-in-out infinite' }),
  names: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg-subtle' }),
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, paddingLeft: 4, paddingRight: 1.5, listStyle: 'none' }),
  item: css.class({ display: 'flex', alignItems: 'center', gap: 1, minHeight: '32px', fontSize: 'sm', color: 'fg', phone: { minHeight: '44px' } }),
  itemName: css.class({ flex: 'none', maxWidth: '40%' }),
  itemFact: css.class({ minWidth: 0, flex: 1, color: 'fg-subtle', fontSize: 'xs' }),
}

const working = {
  card: css.class({ display: 'flex', flexDirection: 'column', borderColor: 'border-strong' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '36px',
    paddingInline: 0.5,
    paddingRight: 1,
    fontSize: 'sm',
    color: 'fg',
    phone: { minHeight: '44px', gap: 0.75 },
  }),
  toggle: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '28px',
    height: '28px',
    padding: 0,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-expanded="true"] > span': { transform: 'rotate(90deg)' },
  }),
  spinner: css.class({
    flex: 'none',
    width: '12px',
    height: '12px',
    borderWidth: '1.5px',
    borderStyle: 'solid',
    borderColor: 'fg-subtle',
    borderTopColor: 'transparent',
    borderRadius: 'round',
    animation: 'spin 0.9s linear infinite',
  }),
  word: css.class({ flex: 'none', fontWeight: 'semibold' }),
  detail: css.class({ minWidth: 0, flex: 1, fontFamily: 'mono', fontSize: 'xs', color: 'fg-muted' }),
  duration: css.class({ flex: 'none', color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  open: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
  }),
  /** A phone keeps the arrow: the words stay for screen readers. */
  openWords: css.class({ phone: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)' } }),
  steps: css.class({
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    paddingTop: 0,
    paddingBottom: 1,
    paddingLeft: 5,
    paddingRight: 1,
    listStyle: 'none',
  }),
  step: css.class({ display: 'flex', alignItems: 'center', gap: 1, minHeight: '28px', fontSize: 'xs', color: 'fg-muted' }),
  stepTool: css.class({ flex: 'none', color: 'fg' }),
}

const stepMarks = {
  running: css.class({
    flex: 'none',
    width: '6px',
    height: '6px',
    borderRadius: 'round',
    backgroundColor: 'accent',
    animation: 'pulse 1.4s ease-in-out infinite',
  }),
  approval: css.class({ flex: 'none', width: '6px', height: '6px', borderRadius: 'round', backgroundColor: 'warning' }),
  done: css.class({ flex: 'none', width: '6px', height: '6px', borderRadius: 'round', backgroundColor: 'success' }),
  failed: css.class({ flex: 'none', width: '6px', height: '6px', borderRadius: 'round', backgroundColor: 'danger' }),
} satisfies Record<Step['status'], string>

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** `12s`, `4m 05s`, `1h 03m`: how long a job has run. */
const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

const LiveWorkDef = Html.component({
  name: 'LiveWork',
  props: LiveWorkProps,
  model: LiveWorkModel,
  message: LiveWorkMessage,
  events: LiveWorkEvents,
})

export const LiveWorkNoDeps = LiveWorkDef.make({
  init: $ =>
    $.set({ jobs: [], subagents: [], now: 0, open: [], error: '', turn: { runId: '', startedAt: 0, steps: [] }, working: false }).run(
      LoadLiveWork.make({ threadId: $.props.threadId }),
    ),
  subscriptions: $ => {
    const running = $.props.busy && $.props.runId !== ''
    return [
      Subscription.make('refresh', [$.props.threadId, $.model.jobs.length + $.model.subagents.length > 0] as const, refreshes),
      Subscription.make('calls', [$.props.threadId] as const, watchCalls),
      running ? Subscription.make('turn', [$.props.runId] as const, readTurn) : false,
      running ? Subscription.make('tick', ticks) : false,
    ]
  },
  update: {
    Loaded: ($, { live, now }) => $.evolve({ ...live, now }),
    TurnStarted: ($, { runId, startedAt }) =>
      $.evolve({
        turn: runId === $.model.turn.runId ? { ...$.model.turn, startedAt } : { runId, startedAt, steps: [] },
        now: Math.max($.model.now, startedAt),
      }),
    Called: ($, step) => {
      const turn = step.runId === $.model.turn.runId ? $.model.turn : { runId: step.runId, startedAt: step.at, steps: [] }
      if (turn.steps.some(each => each.callId === step.callId)) return $
      const next: Step = { callId: step.callId, tool: step.tool, detail: step.detail, startedAt: step.at, endedAt: null, status: 'running' }
      // A turn of hundreds of calls keeps its last 200 in the fold: the timeline holds them all.
      return $.evolve({ turn: { ...turn, steps: [...turn.steps, next].slice(-200) }, now: Math.max($.model.now, step.at) })
    },
    Finished: ($, { runId, callId, failed, at }) =>
      runId === $.model.turn.runId
        ? $.evolve({
            turn: { ...$.model.turn, steps: withStep($.model.turn.steps, callId, step => ({ ...step, endedAt: at, status: failed ? 'failed' : 'done' })) },
          })
        : $,
    Parked: ($, { runId, callId }) =>
      runId === $.model.turn.runId
        ? $.evolve({ turn: { ...$.model.turn, steps: withStep($.model.turn.steps, callId, step => ({ ...step, status: 'approval' })) } })
        : $,
    Ticked: ($, { now }) => $.evolve({ now }),
    ToggledWorking: $ => $.evolve({ working: !$.model.working }),
    PressedRuns: $ => $.emit(LiveWorkEvents.Open({ kind: 'runs', params: {} })),
    Refresh: $ => $.run(LoadLiveWork.make({ threadId: $.props.threadId })),
    Toggled: ($, { kind }) => $.evolve({ open: $.model.open.includes(kind) ? $.model.open.filter(each => each !== kind) : [...$.model.open, kind] }),
    PressedOpen: ($, { threadId }) => $.emit(LiveWorkEvents.Open({ kind: 'thread', params: { threadId } })),
    PressedStopJob: ($, { name }) => $.evolve({ error: '' }).run(StopLive.make({ target: { _tag: 'Job', name } })),
    PressedStopSubagent: ($, { runId, title }) => $.evolve({ error: '' }).run(StopLive.make({ target: { _tag: 'Subagent', runId, title } })),
    Stopped: $ => $.run(LoadLiveWork.make({ threadId: $.props.threadId })),
    Failed: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const header = (kind: Kind, label: string, names: ReadonlyArray<string>) =>
      h.button
        .key(kind)
        .attr('type', 'button')
        .class(classes(styles.row, phoneTargets))
        .attr('data-part', `live-${kind}`)
        .attr('aria-expanded', model.open.includes(kind) ? 'true' : 'false')
        .on('click', LiveWorkMessage.Toggled({ kind }))
        .children(h.span.class(styles.dot).attr('aria-hidden', 'true'), label, h.span.class(styles.names).children(names.join(' · ')))
    const button = (label: string, aria: string, message: typeof LiveWorkMessage.Type, part: string) =>
      h.button
        .attr('type', 'button')
        .class(classes(control, phoneTargets))
        .attr('data-live-action', part)
        .attr('aria-label', aria)
        .on('click', message)
        .children(label)
    const jobs = model.jobs.map(job =>
      h.li
        .key(job.name)
        .class(styles.item)
        .attr('data-live-job', job.name)
        .children(
          h.span.class(classes(styles.itemName, truncate)).children(job.name),
          h.span
            .class(classes(styles.itemFact, truncate))
            .attr('title', job.command)
            .children(`${job.command} · ${elapsed(model.now - job.startedAt)}`),
          button('Stop', `Stop ${job.name}`, LiveWorkMessage.PressedStopJob({ name: job.name }), 'stop'),
        ),
    )
    const subagents = model.subagents.map(child =>
      h.li
        .key(child.runId)
        .class(styles.item)
        .attr('data-live-subagent', child.runId)
        .children(
          h.span.class(classes(styles.itemName, truncate)).children(child.title),
          h.span.class(classes(styles.itemFact, truncate)).children(child.state),
          button('Open', `Open ${child.title}`, LiveWorkMessage.PressedOpen({ threadId: child.threadId }), 'open'),
          button('Stop', `Stop ${child.title}`, LiveWorkMessage.PressedStopSubagent({ runId: child.runId, title: child.title }), 'stop'),
        ),
    )
    return h.div.attr('data-part', 'live-work').children(
      h.props.busy ? workingView(h, model) : null,
      ...(model.jobs.length === 0
        ? []
        : [
            header(
              'processes',
              `${count(model.jobs.length, 'job', 'jobs')} running`,
              model.jobs.map(job => job.name),
            ),
            ...(model.open.includes('processes')
              ? [
                  h.ul
                    .key('processes:list')
                    .class(styles.list)
                    .attr('data-part', 'live-processes-list')
                    .children(...jobs),
                ]
              : []),
          ]),
      ...(model.subagents.length === 0
        ? []
        : [
            header(
              'subagents',
              `${count(model.subagents.length, 'subagent', 'subagents')} working`,
              model.subagents.map(child => child.title),
            ),
            ...(model.open.includes('subagents')
              ? [
                  h.ul
                    .key('subagents:list')
                    .class(styles.list)
                    .attr('data-part', 'live-subagents-list')
                    .children(...subagents),
                ]
              : []),
          ]),
      ...(model.error === '' ? [] : [h.p.class(inlineError).attr('role', 'alert').children(model.error)]),
    )
  },
})

/** How long a step ran, or has run: a running step counts to the page's last tick. */
const stepTime = (step: Step, now: number) => elapsed((step.endedAt ?? now) - step.startedAt)

/**
 * DSH's Working row: the fold, a spinner, what the turn does now (mono, cut to one line, whole on hover), how long that
 * has taken (the running call's time, else the turn's), and Open in Runs. Unfolded, the calls so far, each with its mark
 * and time.
 */
const workingView = (h: Html.H<typeof LiveWorkMessage.Type>, model: typeof LiveWorkModel.Type) => {
  const steps = model.turn.steps
  const current = currentStep(steps)
  const live = current !== undefined && (current.status === 'running' || current.status === 'approval')
  const since = live ? current.startedAt : model.turn.startedAt
  const duration = since > 0 ? elapsed(model.now - since) : ''
  return h.div
    .key('working')
    .class(classes(stackCard, working.card))
    .attr('data-part', 'working')
    .attr('data-run', model.turn.runId)
    .children(
      h.div.class(classes(working.row, phoneTargets)).children(
        h.button
          .attr('type', 'button')
          .class(working.toggle)
          .attr('data-part', 'working-toggle')
          .attr('aria-expanded', model.working ? 'true' : 'false')
          .attr('aria-label', model.working ? 'Fold the steps' : `Show the steps so far (${steps.length})`)
          .attr('data-tip', model.working ? 'Fold the steps' : 'Show the steps so far')
          .on('click', LiveWorkMessage.ToggledWorking())
          .children(h.span.class(iconMasks.chevron).attr('aria-hidden', 'true')),
        h.span.class(working.spinner).attr('aria-hidden', 'true'),
        h.span.class(working.word).attr('role', 'status').children('Working'),
        h.span
          .class(classes(working.detail, truncate))
          .attr('data-part', 'working-detail')
          .attr('data-tip', current?.detail ?? '')
          .children(current?.detail ?? ''),
        h.span.class(working.duration).attr('data-part', 'working-duration').children(duration),
        h.button
          .attr('type', 'button')
          .class(working.open)
          .attr('data-live-action', 'runs')
          .attr('aria-label', 'Open in Runs')
          .on('click', LiveWorkMessage.PressedRuns())
          .children(h.span.class(working.openWords).children('Open in Runs'), h.span.class(stackIcons.external).attr('aria-hidden', 'true')),
      ),
      model.working
        ? h.ol
            .class(working.steps)
            .attr('data-part', 'working-steps')
            .children(
              ...(steps.length === 0
                ? [h.li.class(working.step).children('Thinking')]
                : steps.map(step =>
                    h.li
                      .key(step.callId)
                      .class(working.step)
                      .attr('data-step', step.callId)
                      .attr('data-status', step.status)
                      .children(
                        h.span.class(stepMarks[step.status]).attr('aria-hidden', 'true'),
                        h.span.class(srOnly).children(step.status),
                        h.span.class(working.stepTool).children(Format.toolLabel(step.tool)),
                        h.span.class(classes(working.detail, truncate)).attr('data-tip', step.detail).children(step.detail),
                        h.span.class(working.duration).children(stepTime(step, model.now)),
                      ),
                  )),
            )
        : null,
    )
}

/** Live work on Effect UI: its reads and stops go through the page's connection and dialog, provided at mount. */
export const LiveWork = LiveWorkNoDeps.pipe(Component.provide([LoadLiveWork.layer, StopLive.layer.pipe(Layer.provide(PageDialog.layer))]))
