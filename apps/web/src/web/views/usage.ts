import { agentEvents } from '@maocode/agent-loop/contracts'
import { UsageGroup, usageReport } from '@maocode/observability'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { inlineError, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'

const Model = Schema.Struct({ byThread: Schema.Array(UsageGroup), byModel: Schema.Array(UsageGroup), error: Schema.String })
type Model = typeof Model.Type

const Message = defineMessageUnion({
  Refresh: {},
  ReceivedUsage: { byThread: Schema.Array(UsageGroup), byModel: Schema.Array(UsageGroup) },
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

const LoadUsage = Command.define('LoadUsage', {
  messages: [Message.ReceivedUsage, Message.Failed],
  execute: Effect.gen(function* () {
    const client = yield* KernelClient
    const byThread = yield* client.invoke(usageReport, { groupBy: 'thread' })
    const byModel = yield* client.invoke(usageReport, { groupBy: 'model' })
    return Message.ReceivedUsage({ byThread: byThread.groups, byModel: byModel.groups })
  }).pipe(Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) })))),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Refresh: () => ({ model, commands: [LoadUsage()] }),
    ReceivedUsage: ({ byThread, byModel }) => ({ model: { ...model, byThread, byModel, error: '' } }),
    Failed: ({ message: error }) => ({ model: { ...model, error } }),
  })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    // Usage is recorded by the models plugin; a turn that finished is the signal to read the report again.
    turns: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, {})))).pipe(
            Stream.filter(event => event._tag === 'TurnFinished'),
            Stream.map(() => Message.Refresh()),
            Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
          ),
      },
    ),
  }))

const cost = (micros: number): string => `$${(micros / 1_000_000).toFixed(micros < 10_000_000 ? 4 : 2)}`

const tokens = (count: number): string => (count < 1000 ? String(count) : `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`)

interface Inputs {
  /** Thread titles by id, so a usage row names its thread instead of its id. */
  readonly titles: Readonly<Record<string, string>>
}

const usageTable = css.class({
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 'md',
  fontVariantNumeric: 'tabular-nums',
  '& th, & td': {
    paddingBlock: 1,
    paddingRight: 0,
    paddingLeft: 2,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    textAlign: 'right',
  },
  '& th:first-child': {
    maxWidth: 0,
    width: '55%',
    paddingLeft: 0,
    overflow: 'hidden',
    fontWeight: 'normal',
    textAlign: 'left',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '& thead th': { color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' },
  '& tr:last-child > *': { borderBottomWidth: 0 },
})

const groupRow = (group: UsageGroup, label: string, h: HtmlBuilder<Message>) =>
  h.keyed('tr')(
    group.key ?? 'none',
    [],
    [
      h.th([h.Scope('row')], [label]),
      h.td([], [String(group.calls)]),
      h.td([], [tokens(group.inputTokens + group.outputTokens)]),
      h.td([], [`${group.estimatedCalls === 0 ? '' : '≈'}${cost(group.costMicros)}`]),
    ],
  )

const table = (options: {
  readonly id: string
  readonly heading: string
  readonly groups: ReadonlyArray<UsageGroup>
  readonly label: (group: UsageGroup) => string
  readonly h: HtmlBuilder<Message>
}) => {
  const h = options.h
  return h.div(
    [],
    [
      options.groups.length === 0
        ? h.p([h.Id(`${options.id}-empty`), h.Class(settingsNote)], [`No model calls recorded per ${options.heading.toLowerCase()} yet.`])
        : h.table(
            [h.Id(options.id), h.Class(usageTable)],
            [
              h.thead(
                [],
                [
                  h.tr(
                    [],
                    [
                      h.th([h.Scope('col')], [options.heading]),
                      h.th([h.Scope('col')], ['Calls']),
                      h.th([h.Scope('col')], ['Tokens']),
                      h.th([h.Scope('col')], ['Cost']),
                    ],
                  ),
                ],
              ),
              h.tbody(
                [],
                options.groups.map(group => groupRow(group, options.label(group), h)),
              ),
            ],
          ),
    ],
  )
}

const view = defineView<Model, Message, Inputs>((model, inputs, h) =>
  h.section(
    [h.Id('usage'), h.Class(settingsPanel)],
    [
      table({
        id: 'usage-by-thread',
        heading: 'Thread',
        groups: model.byThread,
        label: group => (group.key === null ? 'No thread' : (inputs.titles[group.key] ?? group.key)),
        h,
      }),
      table({ id: 'usage-by-model', heading: 'Model', groups: model.byModel, label: group => group.key ?? 'Unknown', h }),
      model.error === '' ? h.p([h.Id('usage-error')], []) : h.p([h.Id('usage-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
    ],
  ),
)

/** Usage as a UI contribution: `usage.report` grouped per thread and per model, read again after every finished turn. */
export const Usage = Bundle.make('Usage', {
  Model,
  Message,
  init: () => ({ model: { byThread: [], byModel: [], error: '' }, commands: [LoadUsage()] }),
  update,
  subscriptions,
  view,
})

export type UsageModel = Model
