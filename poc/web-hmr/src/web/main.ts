import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import type { Document, Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { createThread, Thread, watchThreads } from '../contracts.ts'
import { headingView } from './heading.ts'
import { KernelClient } from './kernel-client.ts'

const Model = Schema.Struct({
  draft: Schema.String,
  threads: Schema.Array(Thread),
  connectionId: Schema.String,
  generation: Schema.Number,
  error: Schema.String,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  UpdatedDraft: { value: Schema.String },
  SubmittedDraft: {},
  CreatedThread: { id: Schema.String },
  FailedKernelRequest: { message: Schema.String },
  ReceivedThreads: { threads: Schema.Array(Thread) },
  ReceivedConnection: { connectionId: Schema.String, generation: Schema.Number },
})
type Message = typeof Message.Type

const CreateThread = Command.define('CreateThread', {
  args: { title: Schema.String },
  messages: [Message.CreatedThread, Message.FailedKernelRequest],
  execute: ({ title }) =>
    KernelClient.use(client => client.invoke(createThread, { title })).pipe(
      Effect.map(thread => Message.CreatedThread({ id: thread.id })),
      Effect.catch(error => Effect.succeed(Message.FailedKernelRequest({ message: `${error.operation}: ${error.message}` }))),
    ),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    UpdatedDraft: ({ value }) => ({ model: { ...model, draft: value } }),
    SubmittedDraft: () => ({ model: { ...model, draft: '' }, commands: [CreateThread({ title: model.draft })] }),
    CreatedThread: () => ({ model: { ...model, error: '' } }),
    FailedKernelRequest: ({ message: error }) => ({ model: { ...model, error } }),
    ReceivedThreads: ({ threads }) => ({ model: { ...model, threads } }),
    ReceivedConnection: ({ connectionId, generation }) => ({ model: { ...model, connectionId, generation } }),
  })

const init = (): Update.Return<Model, Message, KernelClient> => ({
  model: { draft: '', threads: [], connectionId: '', generation: 0, error: '' },
})

const subscriptions = Subscription.make<Model, Message, KernelClient>()(entry => ({
  threads: entry(
    {},
    {
      modelToDependencies: () => ({}),
      dependenciesToStream: () =>
        Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(watchThreads, {})))).pipe(
          Stream.map(threads => Message.ReceivedThreads({ threads })),
          Stream.catch(error => Stream.make(Message.FailedKernelRequest({ message: `${error.operation}: ${error.message}` }))),
        ),
    },
  ),
  connection: entry(
    {},
    {
      modelToDependencies: () => ({}),
      dependenciesToStream: () =>
        Stream.unwrap(KernelClient.use(client => Effect.succeed(client.connection))).pipe(Stream.map(connection => Message.ReceivedConnection(connection))),
    },
  ),
}))

const threadView = (thread: Thread, h: HtmlBuilder<Message>): Html => h.li([h.Key(thread.id), h.DataAttribute('thread', thread.id)], [thread.title])

const view = (model: Model, h: HtmlBuilder<Message>): Document => ({
  title: `Threads (${model.threads.length})`,
  body: h.main(
    [h.Class('app')],
    [
      headingView(h),
      h.form(
        [h.OnSubmit(Message.SubmittedDraft())],
        [
          h.input([h.Id('draft'), h.AriaLabel('Draft title'), h.Value(model.draft), h.OnInput(value => Message.UpdatedDraft({ value }))]),
          h.button([h.Type('submit')], ['New thread']),
        ],
      ),
      h.p([h.Id('connection')], [`connection ${model.connectionId} · generation ${model.generation}`]),
      model.error === '' ? h.p([], []) : h.p([h.Role('alert')], [model.error]),
      h.ul(
        [h.Id('threads')],
        model.threads.map(thread => threadView(thread, h)),
      ),
    ],
  ),
})

export const threadsApplication = { Model, init, update, view, subscriptions }
