import { agentEvents } from '@maocode/agent-loop/contracts'
import { UsageGroup, usageReport } from '@maocode/observability/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { placeable } from './lazy-bundle.ts'

export const Model = Schema.Struct({ byThread: Schema.Array(UsageGroup), byModel: Schema.Array(UsageGroup), error: Schema.String })
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Refresh: {},
  ReceivedUsage: { byThread: Schema.Array(UsageGroup), byModel: Schema.Array(UsageGroup) },
  StartThread: {},
  Failed: { message: Schema.String },
})
export type Message = typeof Message.Type

/** What Settings › Usage tells the shell: its empty tables' "Start a thread" opens a new-thread page. */
export const StartedThread = Schema.TaggedStruct('StartedThread', {})
export type UsageOut = typeof StartedThread.Type

export const LoadUsage = Command.define('LoadUsage', {
  messages: [Message.ReceivedUsage, Message.Failed],
  execute: Effect.gen(function* () {
    const client = yield* KernelClient
    const byThread = yield* client.invoke(usageReport, { groupBy: 'thread' })
    const byModel = yield* client.invoke(usageReport, { groupBy: 'model' })
    return Message.ReceivedUsage({ byThread: byThread.groups, byModel: byModel.groups })
  }).pipe(Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) })))),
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

/**
 * Usage as a UI contribution: `usage.report` grouped per thread and per model, read again after every finished turn. Its
 * update and view load with the settings chunk (`usage-body.ts`).
 */
export const Usage = placeable(
  Bundle.lazy(
    {
      name: 'Usage',
      Model,
      Message,
      init: () => ({ model: { byThread: [], byModel: [], error: '' }, commands: [LoadUsage()] }),
      subscriptions,
    },
    () => import('./usage-body.ts').then(chunk => chunk.body),
  ),
)

export type UsageModel = Model
