import { threadsArchive, threadsCreate, Thread, threadsWatch, ThreadsEvent } from '@maocode/threads/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button, Input, Recipes } from 'foldkit-mixins-ui'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'

const Model = Schema.Struct({ draft: Schema.String, threads: Schema.Array(Thread), error: Schema.String })
type Model = typeof Model.Type

const Message = defineMessageUnion({
  UpdatedDraft: { value: Schema.String },
  SubmittedDraft: {},
  CreatedThread: { threadId: Schema.String, title: Schema.String },
  Selected: { threadId: Schema.String, title: Schema.String },
  ArchiveThread: { threadId: Schema.String },
  Archived: { threadId: Schema.String },
  ReceivedThreads: { event: ThreadsEvent },
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

/** What the thread list tells the shell: the thread the user picked (or just created), so the thread view shows it. */
const SelectedThread = Schema.TaggedStruct('SelectedThread', { threadId: Schema.String, title: Schema.String })

const CreateThread = Command.define('CreateThread', {
  args: { title: Schema.String },
  messages: [Message.CreatedThread, Message.Failed],
  execute: ({ title }: { readonly title: string }) =>
    KernelClient.use(client => client.invoke(threadsCreate, { title })).pipe(
      Effect.map(thread => Message.CreatedThread({ threadId: thread.id, title: thread.title })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const ArchiveThread = Command.define('ArchiveThread', {
  args: { threadId: Schema.String },
  messages: [Message.Archived, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) =>
    KernelClient.use(client => client.invoke(threadsArchive, { thread: threadId })).pipe(
      Effect.map(thread => Message.Archived({ threadId: thread.id })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const applyEvent = (threads: ReadonlyArray<Thread>, event: ThreadsEvent): ReadonlyArray<Thread> => {
  switch (event._tag) {
    case 'Snapshot':
      return event.threads
    case 'Upserted':
      return [...threads.filter(thread => thread.id !== event.thread.id), event.thread]
    case 'Removed':
      return threads.filter(thread => thread.id !== event.thread)
  }
}

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, typeof SelectedThread.Type, KernelClient>>(message, {
    UpdatedDraft: ({ value }) => ({ model: { ...model, draft: value } }),
    SubmittedDraft: () =>
      model.draft.trim() === ''
        ? { model: { ...model, error: 'A thread needs a title.' } }
        : { model: { ...model, draft: '', error: '' }, commands: [CreateThread({ title: model.draft })] },
    CreatedThread: ({ threadId, title }) => ({ model, outMessage: SelectedThread.make({ threadId, title }) }),
    Selected: ({ threadId, title }) => ({ model, outMessage: SelectedThread.make({ threadId, title }) }),
    ArchiveThread: ({ threadId }) => ({ model, commands: [ArchiveThread({ threadId })] }),
    Archived: ({ threadId }) => ({ model: { ...model, threads: model.threads.filter(thread => thread.id !== threadId) } }),
    ReceivedThreads: ({ event }) => ({ model: { ...model, threads: applyEvent(model.threads, event), error: '' } }),
    Failed: ({ message: error }) => ({ model: { ...model, error } }),
  })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    threads: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(threadsWatch, {})))).pipe(
            Stream.map(event => Message.ReceivedThreads({ event })),
            Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
          ),
      },
    ),
  }))

const DraftStyle = Recipes.Input.style({})
const SubmitStyle = Recipes.Button.style({})

const view = defineView<Model, Message>((model, h) =>
  h.section(
    [h.Id('thread-list'), h.Class('panel')],
    [
      h.h2([], ['Threads']),
      h.form(
        [h.OnSubmit(Message.SubmittedDraft())],
        [
          Input.view(
            {
              id: 'thread-draft',
              label: 'Thread title',
              value: model.draft,
              onInput: value => Message.UpdatedDraft({ value }),
              style: DraftStyle,
            },
            h,
          ),
          Button.view({ label: 'New thread', type: 'submit', style: SubmitStyle, attributes: { button: [h.Id('new-thread')] } }, h),
        ],
      ),
      model.error === '' ? h.p([h.Id('thread-list-error')], []) : h.p([h.Id('thread-list-error'), h.Role('alert')], [model.error]),
      model.threads.length === 0
        ? h.p([h.Id('threads-empty')], ['No threads yet.'])
        : h.ul(
            [h.Id('threads')],
            model.threads.map(thread =>
              h.keyed('li')(
                thread.id,
                [h.Class('thread-row')],
                [
                  h.button(
                    [h.Id(`select-${thread.id}`), h.Class('thread-select'), h.OnClick(Message.Selected({ threadId: thread.id, title: thread.title }))],
                    [thread.title],
                  ),
                  h.button(
                    [
                      h.Id(`archive-${thread.id}`),
                      h.Class('thread-archive'),
                      h.AriaLabel(`Archive ${thread.title}`),
                      h.OnClick(Message.ArchiveThread({ threadId: thread.id })),
                    ],
                    ['Archive'],
                  ),
                ],
              ),
            ),
          ),
    ],
  ),
)

/** The thread list as a UI contribution: `threads.watch` is its only data path, and a pick leaves as an OutMessage. */
export const ThreadList = Bundle.make('ThreadList', {
  Model,
  Message,
  init: () => ({ model: { draft: '', threads: [], error: '' } }),
  update,
  subscriptions,
  view,
})

export { SelectedThread }
export type ThreadListModel = Model
