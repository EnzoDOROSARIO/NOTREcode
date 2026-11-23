import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button, Input, Item, Recipes } from 'foldkit-mixins-ui'
import { createThread, Thread, watchThreads } from '../contracts.ts'
import { KernelClient } from './kernel-client.ts'

/**
 * The thread list as a UI plugin contribution: one Bundle (Model, Message, Commands, Subscriptions, view) that the shell
 * places under a field of its own Model. Kernel operations are its only data path.
 */
const Model = Schema.Struct({ draft: Schema.String, threads: Schema.Array(Thread), error: Schema.String })
type Model = typeof Model.Type

const Message = defineMessageUnion({
  UpdatedDraft: { value: Schema.String },
  SubmittedDraft: {},
  CreatedThread: { id: Schema.String },
  FailedKernelRequest: { message: Schema.String },
  ReceivedThreads: { threads: Schema.Array(Thread) },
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
  })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(() => ({
    threads: Subscription.persistentEntry(
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(watchThreads, {})))).pipe(
        Stream.map(threads => Message.ReceivedThreads({ threads })),
        Stream.catch(error => Stream.make(Message.FailedKernelRequest({ message: `${error.operation}: ${error.message}` }))),
      ),
    ),
  }))

const DraftStyle = Recipes.Input.style({})
const SubmitStyle = Recipes.Button.style({})
const ThreadStyle = Recipes.Item.style({})
const ThreadsStyle = Recipes.ItemGroup.style({})

const submitLabel = 'New thread'

const view = defineView<Model, Message>((model, h) =>
  h.section(
    [h.Class('thread-list')],
    [
      h.form(
        [h.OnSubmit(Message.SubmittedDraft())],
        [
          Input.view(
            {
              id: 'draft',
              value: model.draft,
              onInput: value => Message.UpdatedDraft({ value }),
              style: DraftStyle,
              draw: ({ input }, h) => h.input([...input, h.AriaLabel('Draft title')]),
            },
            h,
          ),
          Button.view({ label: submitLabel, type: 'submit', style: SubmitStyle, attributes: { button: [h.Id('new-thread')] } }, h),
        ],
      ),
      model.error === '' ? h.p([], []) : h.p([h.Role('alert')], [model.error]),
      h.div(
        [h.Id('threads')],
        [
          Item.group(
            { label: 'Threads', items: model.threads.map(thread => ({ key: thread.id, title: thread.title })), style: ThreadsStyle, itemStyle: ThreadStyle },
            h,
          ),
        ],
      ),
    ],
  ),
)

export const ThreadList = Bundle.make('ThreadList', {
  Model,
  Message,
  init: () => ({ model: { draft: '', threads: [], error: '' } }),
  update,
  subscriptions,
  view,
})
