import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { agentEvents, isAgentProgress } from '@maocode/agent-loop/contracts'
import { agentChildren } from '@maocode/delegation/contracts'
import { processesList } from '@maocode/processes/contracts'
import { Effect, Schema, Stream } from 'effect'
import { classes, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { KernelClient } from '../kernel-client.ts'

/**
 * DSH's live work above the composer: the background jobs this thread started that still run (`processes.list`) and
 * the subagents it delegated to that still work (`agent.children`), one quiet row each, read when the thread opens, when
 * a turn finishes and every 15 seconds while something runs. A row opens the panel that lists them; nothing running
 * draws nothing.
 */

const Live = Schema.Struct({ jobs: Schema.Array(Schema.String), subagents: Schema.Array(Schema.String) })
type Live = typeof Live.Type

const LiveWorkProps = Schema.Struct({ threadId: Schema.String })

export const LiveWorkMessage = UiSchema.TaggedEnum({
  Loaded: { live: Live },
  Refresh: {},
  Pressed: { kind: Schema.Literals(['processes', 'subagents']) },
})

const LiveWorkEvents = UiSchema.TaggedEnum({ Open: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.String) } })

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
              Effect.map(processes => processes.filter(process => process.status === 'running').map(process => process.name)),
              Effect.orElseSucceed((): ReadonlyArray<string> => []),
            ),
            client.invoke(agentChildren, { threadId }).pipe(
              Effect.map(children => children.filter(child => !settled.includes(child.state)).map(child => child.title)),
              Effect.orElseSucceed((): ReadonlyArray<string> => []),
            ),
          ],
          { concurrency: 'unbounded' },
        ).pipe(Effect.map(([jobs, subagents]) => LiveWorkMessage.Loaded({ live: { jobs, subagents } })))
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
  }),
  dot: css.class({ flex: 'none', width: '7px', height: '7px', borderRadius: 'round', backgroundColor: 'accent', animation: 'pulse 1.4s ease-in-out infinite' }),
  names: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg-subtle' }),
}

const count = (items: ReadonlyArray<string>, one: string, many: string) => `${items.length} ${items.length === 1 ? one : many}`

const LiveWorkDef = Html.component({
  name: 'LiveWork',
  props: LiveWorkProps,
  model: Live,
  message: LiveWorkMessage,
  events: LiveWorkEvents,
})

export const LiveWorkNoDeps = LiveWorkDef.make({
  init: $ => $.set({ jobs: [], subagents: [] }).run(LoadLiveWork.make({ threadId: $.props.threadId })),
  subscriptions: $ => [Subscription.make('refresh', [$.props.threadId, $.model.jobs.length + $.model.subagents.length > 0] as const, refreshes)],
  update: {
    Loaded: ($, { live }) => $.set(live),
    Refresh: $ => $.run(LoadLiveWork.make({ threadId: $.props.threadId })),
    Pressed: ($, { kind }) => $.emit(LiveWorkEvents.Open({ kind, params: { threadId: $.props.threadId } })),
  },
  view: (h, live: Live) => {
    const row = (kind: 'processes' | 'subagents', label: string, names: ReadonlyArray<string>) =>
      h.button
        .key(kind)
        .attr('type', 'button')
        .class(classes(styles.row, phoneTargets))
        .attr('data-part', `live-${kind}`)
        .on('click', LiveWorkMessage.Pressed({ kind }))
        .children(h.span.class(styles.dot).attr('aria-hidden', 'true'), label, h.span.class(styles.names).children(names.join(' · ')))
    return h.div
      .attr('data-part', 'live-work')
      .children(
        ...(live.jobs.length === 0 ? [] : [row('processes', `${count(live.jobs, 'job', 'jobs')} running`, live.jobs)]),
        ...(live.subagents.length === 0 ? [] : [row('subagents', `${count(live.subagents, 'subagent', 'subagents')} working`, live.subagents)]),
      )
  },
})

/** Live work on Effect UI: its reads go through the page's connection, provided by the panel at mount. */
export const LiveWork = LiveWorkNoDeps.pipe(Component.provide(LoadLiveWork.layer))
