import { agentEvents } from '@maocode/agent-loop'
import { UsageGroup, usageReport } from '@maocode/observability'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { Button, Recipes } from 'foldkit-mixins-ui'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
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

const RefreshStyle = Recipes.Button.style({})

const cost = (micros: number): string => `$${(micros / 1_000_000).toFixed(4)}`

const groupRow = (group: UsageGroup, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    group.key ?? 'none',
    [h.Class('usage-row')],
    [
      `${group.key ?? 'no thread'} · ${group.calls} calls · ${group.inputTokens + group.outputTokens} tokens · ${cost(group.costMicros)}${
        group.estimatedCalls === 0 ? '' : ` · ${group.estimatedCalls} estimated`
      }`,
    ],
  )

const view = defineView<Model, Message>((model, h) =>
  h.section(
    [h.Id('usage'), h.Class('panel')],
    [
      h.h2([], ['Usage']),
      Button.view({ label: 'Refresh usage', style: RefreshStyle, onClick: Message.Refresh(), attributes: { button: [h.Id('usage-refresh')] } }, h),
      h.h3([], ['By thread']),
      model.byThread.length === 0
        ? h.p([h.Id('usage-by-thread-empty')], ['No usage recorded yet.'])
        : h.ul(
            [h.Id('usage-by-thread')],
            model.byThread.map(group => groupRow(group, h)),
          ),
      h.h3([], ['By model']),
      model.byModel.length === 0
        ? h.p([h.Id('usage-by-model-empty')], ['No usage recorded yet.'])
        : h.ul(
            [h.Id('usage-by-model')],
            model.byModel.map(group => groupRow(group, h)),
          ),
      model.error === '' ? h.p([h.Id('usage-error')], []) : h.p([h.Id('usage-error'), h.Role('alert')], [model.error]),
    ],
  ),
)

/** Usage as a UI contribution: `usage.report` grouped per thread and per model. */
export const Usage = Bundle.make('Usage', {
  Model,
  Message,
  init: () => ({ model: { byThread: [], byModel: [], error: '' }, commands: [LoadUsage()] }),
  update,
  subscriptions,
  view,
})

export type UsageModel = Model
