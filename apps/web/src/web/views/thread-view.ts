import { AgentEvent, agentEvents, agentInterrupt, agentRun } from '@maocode/agent-loop'
import { Message as ThreadMessageSchema, type Message as ThreadMessage, MessagesEvent, messagesSend, messagesWatch } from '@maocode/threads/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button, Recipes } from 'foldkit-mixins-ui'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { messageView } from '../message-parts.ts'

const Model = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  messages: Schema.Array(ThreadMessageSchema),
  draft: Schema.String,
  /** The current step's streamed text, from `agent.events`: a live preview until the message is posted. */
  streaming: Schema.String,
  runId: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  UpdatedDraft: { value: Schema.String },
  Submitted: {},
  StartedRun: { runId: Schema.String },
  ReceivedMessages: { event: MessagesEvent },
  ReceivedAgentEvent: { event: AgentEvent },
  Interrupt: {},
  Interrupted: {},
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

/** What the thread view tells the shell: a new turn started, so run control follows that run. */
const StartedRun = Schema.TaggedStruct('StartedRun', { runId: Schema.String })

const SendMessage = Command.define('SendMessage', {
  args: { threadId: Schema.String, text: Schema.String },
  messages: [Message.StartedRun, Message.Failed],
  execute: ({ threadId, text }: { readonly threadId: string; readonly text: string }) =>
    Effect.gen(function* () {
      const client = yield* KernelClient
      yield* client.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] })
      const run = yield* client.invoke(agentRun, { threadId })
      return Message.StartedRun({ runId: run.runId })
    }).pipe(Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) })))),
})

const InterruptTurn = Command.define('InterruptTurn', {
  args: { runId: Schema.String },
  messages: [Message.Interrupted, Message.Failed],
  execute: ({ runId }: { readonly runId: string }) =>
    KernelClient.use(client => client.invoke(agentInterrupt, { runId })).pipe(
      Effect.map(() => Message.Interrupted()),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const upsert = (messages: ReadonlyArray<ThreadMessage>, next: ThreadMessage): ReadonlyArray<ThreadMessage> => {
  const index = messages.findIndex(message => message.id === next.id)
  if (index === -1) return [...messages, next].sort((left, right) => left.seq - right.seq)
  return messages.map(message => (message.id === next.id ? next : message))
}

const appendStream = (streaming: string, delta: string): string => (streaming === '' ? delta : `${streaming}${delta}`)

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, typeof StartedRun.Type, KernelClient>>(message, {
    UpdatedDraft: ({ value }) => ({ model: { ...model, draft: value } }),
    Submitted: () =>
      model.draft.trim() === '' || model.threadId === ''
        ? { model: { ...model, error: 'Type a message first.' } }
        : { model: { ...model, draft: '', streaming: '', busy: true, error: '' }, commands: [SendMessage({ threadId: model.threadId, text: model.draft })] },
    StartedRun: ({ runId }) => ({ model: { ...model, runId, busy: true, error: '' }, outMessage: StartedRun.make({ runId }) }),
    ReceivedMessages: ({ event }) =>
      event._tag === 'Snapshot'
        ? // A resumed watch snapshots only the messages after its cursor, so merge by id instead of replacing.
          { model: { ...model, messages: event.messages.reduce(upsert, model.messages), error: '' } }
        : { model: { ...model, messages: upsert(model.messages, event.message), error: '' } },
    ReceivedAgentEvent: ({ event }) => {
      switch (event._tag) {
        case 'StepStarted':
          return { model: { ...model, streaming: '' } }
        case 'TextDelta':
          return { model: { ...model, streaming: appendStream(model.streaming, event.delta) } }
        case 'ToolCalled':
          return { model: { ...model, streaming: appendStream(model.streaming, `\n[tool ${event.operationId}]\n`) } }
        case 'ToolFinished':
          return { model: { ...model, streaming: appendStream(model.streaming, event.isError ? ' [failed]\n' : ' [done]\n') } }
        case 'ApprovalNeeded':
          return { model: { ...model, streaming: appendStream(model.streaming, `\n[approval needed: ${event.reason}]\n`) } }
        case 'TurnFinished':
          return { model: { ...model, busy: false } }
        case 'ReasoningDelta':
        case 'Compacted':
        case 'StepFinished':
          return { model }
      }
    },
    Interrupt: () => (model.runId === '' ? { model } : { model, commands: [InterruptTurn({ runId: model.runId })] }),
    Interrupted: () => ({ model: { ...model, busy: false } }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
  })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    messages: entry(
      { threadId: Schema.String },
      {
        modelToDependencies: model => ({ threadId: model.threadId }),
        dependenciesToStream: ({ threadId }) =>
          threadId === ''
            ? Stream.empty
            : Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId })))).pipe(
                Stream.map(event => Message.ReceivedMessages({ event })),
                Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
              ),
      },
    ),
    agent: entry(
      { threadId: Schema.String },
      {
        modelToDependencies: model => ({ threadId: model.threadId }),
        dependenciesToStream: ({ threadId }) =>
          threadId === ''
            ? Stream.empty
            : Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, { threadId })))).pipe(
                Stream.map(event => Message.ReceivedAgentEvent({ event })),
                Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
              ),
      },
    ),
  }))

const SendStyle = Recipes.Button.style({})
const InterruptStyle = Recipes.Button.style({})

const view = defineView<Model, Message>((model, h) =>
  h.section(
    [h.Id('thread-view'), h.Class('panel')],
    model.threadId === ''
      ? [h.h2([], ['Thread']), h.p([h.Id('thread-empty')], ['Select a thread.'])]
      : [
          h.h2([h.Id('thread-title')], [model.title]),
          h.div(
            [h.Id('messages')],
            model.messages.map(message => messageView(message, h)),
          ),
          h.div([h.Id('thread-streaming'), h.AriaLive('polite'), h.AriaLabel('Live turn output'), h.Class('streaming')], [model.streaming]),
          h.form(
            [h.OnSubmit(Message.Submitted())],
            [
              h.textarea([
                h.Id('message-draft'),
                h.Class('composer'),
                h.AriaLabel('Message'),
                h.Placeholder('Message the agent'),
                h.Value(model.draft),
                h.OnInput(value => Message.UpdatedDraft({ value })),
              ]),
              h.div(
                [h.Class('composer-actions')],
                [
                  Button.view(
                    { label: 'Send', type: 'submit', style: SendStyle, disabled: model.draft.trim() === '', attributes: { button: [h.Id('send')] } },
                    h,
                  ),
                  Button.view(
                    { label: 'Interrupt', style: InterruptStyle, disabled: !model.busy || model.runId === '', attributes: { button: [h.Id('interrupt')] } },
                    h,
                  ),
                ],
              ),
            ],
          ),
          model.error === '' ? h.p([h.Id('thread-error')], []) : h.p([h.Id('thread-error'), h.Role('alert')], [model.error]),
        ],
  ),
)

/** The thread view as a UI contribution: `messages.watch` (resumed by the transport) plus live `agent.events`. */
export const ThreadView = Bundle.make('ThreadView', {
  Model,
  Message,
  init: () => ({ model: { threadId: '', title: '', messages: [], draft: '', streaming: '', runId: '', busy: false, error: '' } }),
  update,
  subscriptions,
  view,
})

/** The slice the shell writes when the user picks a thread: a fresh view for that thread. */
export const threadViewInitial = (threadId: string, title: string): Model => ({
  threadId,
  title,
  messages: [],
  draft: '',
  streaming: '',
  runId: '',
  busy: false,
  error: '',
})

export { StartedRun }
export type ThreadViewModel = Model
