import { threadsArchive, Thread, threadsWatch, ThreadsEvent } from '@maocode/threads/contracts'
import { Clock, Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button, Recipes } from 'foldkit-mixins-ui'
import { describeError } from '../errors.ts'
import { Format } from '../format.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'

const Model = Schema.Struct({
  threads: Schema.Array(Thread),
  /** The clock the row ages are drawn against, ticked by a subscription so the view stays pure. */
  now: Schema.Number,
  error: Schema.String,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  StartedNew: {},
  Selected: { threadId: Schema.String, title: Schema.String },
  ArchiveThread: { threadId: Schema.String },
  Archived: { threadId: Schema.String },
  ReceivedThreads: { event: ThreadsEvent },
  Ticked: { now: Schema.Number },
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

/** What the thread list tells the shell: the thread the user picked, or that they want a new one. */
const SelectedThread = Schema.TaggedStruct('SelectedThread', { threadId: Schema.String, title: Schema.String })
const StartedThread = Schema.TaggedStruct('StartedThread', {})
const ThreadListOut = Schema.Union([SelectedThread, StartedThread])
type ThreadListOut = typeof ThreadListOut.Type

const ArchiveThread = Command.define('ArchiveThread', {
  args: { threadId: Schema.String },
  messages: [Message.Archived, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) =>
    KernelClient.use(client => client.invoke(threadsArchive, { thread: threadId })).pipe(
      Effect.map(thread => Message.Archived({ threadId: thread.id })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const ReadClock = Command.define('ReadClock', {
  messages: [Message.Ticked],
  execute: Effect.map(Clock.currentTimeMillis, now => Message.Ticked({ now })),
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
  Message.match<Update.ReturnWithOutMessage<Model, Message, ThreadListOut, KernelClient>>(message, {
    StartedNew: () => ({ model, outMessage: StartedThread.make({}) }),
    Selected: ({ threadId, title }) => ({ model, outMessage: SelectedThread.make({ threadId, title }) }),
    ArchiveThread: ({ threadId }) => ({ model, commands: [ArchiveThread({ threadId })] }),
    Archived: ({ threadId }) => ({ model: { ...model, threads: model.threads.filter(thread => thread.id !== threadId) } }),
    ReceivedThreads: ({ event }) => ({ model: { ...model, threads: applyEvent(model.threads, event), error: '' }, commands: [ReadClock()] }),
    Ticked: ({ now }) => ({ model: { ...model, now } }),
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
    clock: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () => Stream.tick('30 seconds').pipe(Stream.mapEffect(() => Effect.map(Clock.currentTimeMillis, now => Message.Ticked({ now })))),
      },
    ),
  }))

const NewThreadStyle = Recipes.Button.style({ variant: 'ghost', tone: 'neutral' })
const ArchiveStyle = Recipes.Button.style({ variant: 'icon', tone: 'neutral', size: 'sm' })

interface Inputs {
  /** The thread the main column shows, so its row reads as current. */
  readonly activeId: string
}

const row = (model: Model, thread: Thread, inputs: Inputs, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    thread.id,
    [h.Class('thread-row'), h.DataAttribute('active', thread.id === inputs.activeId ? 'true' : 'false')],
    [
      h.button(
        [
          h.Id(`select-${thread.id}`),
          h.Class('thread-select'),
          ...(thread.id === inputs.activeId ? [h.AriaCurrent('page')] : []),
          h.OnClick(Message.Selected({ threadId: thread.id, title: thread.title })),
        ],
        [h.span([h.Class('thread-title')], [thread.title]), h.span([h.Class('thread-age')], [Format.relativeTime({ now: model.now, at: thread.updatedAt })])],
      ),
      Button.view(
        {
          label: `Archive ${thread.title}`,
          icon: icon('archive', h),
          style: ArchiveStyle,
          onClick: Message.ArchiveThread({ threadId: thread.id }),
          attributes: { button: [h.Id(`archive-${thread.id}`), h.Class('thread-archive')] },
        },
        h,
      ),
    ],
  )

const view = defineView<Model, Message, Inputs>((model, inputs, h) => {
  const threads = [...model.threads].filter(thread => thread.archivedAt === null).sort((left, right) => right.updatedAt - left.updatedAt)
  return h.div(
    [h.Id('thread-list'), h.Class('thread-list')],
    [
      Button.view(
        {
          label: 'New thread',
          icon: icon('plus', h),
          style: NewThreadStyle,
          onClick: Message.StartedNew(),
          attributes: { button: [h.Id('new-thread'), h.Class('new-thread')] },
        },
        h,
      ),
      model.error === '' ? h.p([h.Id('thread-list-error')], []) : h.p([h.Id('thread-list-error'), h.Class('inline-error'), h.Role('alert')], [model.error]),
      threads.length === 0
        ? h.ul([h.Id('threads'), h.AriaLabel('Threads')], [])
        : h.ul(
            [h.Id('threads'), h.AriaLabel('Threads')],
            threads.map(thread => row(model, thread, inputs, h)),
          ),
    ],
  )
})

/** The thread list as a UI contribution: `threads.watch` is its only data path, and a pick leaves as an OutMessage. */
export const ThreadList = Bundle.make('ThreadList', {
  Model,
  Message,
  init: () => ({ model: { threads: [], now: 0, error: '' }, commands: [ReadClock()] }),
  update,
  subscriptions,
  view,
})

export { SelectedThread }
export type ThreadListModel = Model
