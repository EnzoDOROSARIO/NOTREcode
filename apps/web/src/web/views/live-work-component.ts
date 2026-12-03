import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { agentEvents, agentInterrupt, isAgentProgress } from '@maocode/agent-loop/contracts'
import { agentChildren } from '@maocode/delegation/contracts'
import { processesList, processesStop } from '@maocode/processes/contracts'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { Clock, Effect, Layer, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'

/**
 * DSH's live work above the composer: the background jobs this thread started that still run (`processes.list`) and
 * the subagents it delegated to that still work (`agent.children`), one quiet row per kind that opens in place: each job
 * with its command, how long it has run and Stop (`processes.stop`), each subagent with its state, Open (its own thread
 * in a tab) and Stop (`agent.interrupt`). Stop asks the page dialog first. Read when the thread opens, when a turn
 * finishes and every 15 seconds while something runs; nothing running draws nothing.
 */

const Job = Schema.Struct({ name: Schema.String, command: Schema.String, startedAt: Schema.Number })
const Subagent = Schema.Struct({ threadId: Schema.String, runId: Schema.String, title: Schema.String, state: Schema.String })

const Live = Schema.Struct({ jobs: Schema.Array(Job), subagents: Schema.Array(Subagent) })
type Live = typeof Live.Type

const Kind = Schema.Literals(['processes', 'subagents'])
type Kind = typeof Kind.Type

const LiveWorkProps = Schema.Struct({ threadId: Schema.String })

export const LiveWorkMessage = UiSchema.TaggedEnum({
  Loaded: { live: Live, now: Schema.Number },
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
  init: $ => $.set({ jobs: [], subagents: [], now: 0, open: [], error: '' }).run(LoadLiveWork.make({ threadId: $.props.threadId })),
  subscriptions: $ => [Subscription.make('refresh', [$.props.threadId, $.model.jobs.length + $.model.subagents.length > 0] as const, refreshes)],
  update: {
    Loaded: ($, { live, now }) => $.evolve({ ...live, now }),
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

/** Live work on Effect UI: its reads and stops go through the page's connection and dialog, provided at mount. */
export const LiveWork = LiveWorkNoDeps.pipe(Component.provide([LoadLiveWork.layer, StopLive.layer.pipe(Layer.provide(PageDialog.layer))]))
