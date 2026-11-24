import { AgentEvent, agentEvents, agentInterrupt, agentRun, agentSteer, agentsList } from '@maocode/agent-loop/contracts'
import {
  Message as ThreadMessageSchema,
  type Message as ThreadMessage,
  MessagesEvent,
  messagesSend,
  messagesWatch,
  threadsCreate,
} from '@maocode/threads/contracts'
import { Effect, Option, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button, Recipes } from 'foldkit-mixins-ui'
import { describeError } from '../errors.ts'
import { Format } from '../format.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { markdownView } from '../markdown.ts'
import { type Item, timelineItems, type ToolRow } from '../timeline.ts'

const LiveToolStatus = Schema.Literals(['running', 'approval', 'done', 'failed'])

const LiveStep = Schema.Struct({
  runId: Schema.String,
  step: Schema.Number,
  text: Schema.String,
  calls: Schema.Array(Schema.Struct({ callId: Schema.String, operationId: Schema.String, input: Schema.Json })),
})
type LiveStep = typeof LiveStep.Type

const Model = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  messages: Schema.Array(ThreadMessageSchema),
  draft: Schema.String,
  /** The running step from `agent.events`: a preview drawn in place until the step's message is posted. */
  live: LiveStep,
  toolStatus: Schema.Record(Schema.String, LiveToolStatus),
  /** The tool call the run is parked on, from `ApprovalNeeded`. */
  approvalCallId: Schema.String,
  /** Tool rows the reader opened. */
  expanded: Schema.Array(Schema.String),
  runId: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
  /** The participant this page is signed in as, and the agent choice for this thread: set by the picker. */
  me: Schema.String,
  agent: Schema.Struct({ id: Schema.String, model: Schema.String }),
  /** The installation's default agent, which a thread with no picker choice runs with. */
  defaultAgent: Schema.Struct({ id: Schema.String, model: Schema.String }),
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  UpdatedDraft: { value: Schema.String },
  Submitted: {},
  CreatedThread: { threadId: Schema.String, title: Schema.String, text: Schema.String },
  StartedRun: { runId: Schema.String },
  Steered: { runId: Schema.String, delivered: Schema.String },
  ReceivedMessages: { event: MessagesEvent },
  ReceivedAgentEvent: { event: AgentEvent },
  ReceivedContext: { me: Schema.String, agentId: Schema.String, model: Schema.String },
  ToggledTool: { callId: Schema.String },
  Interrupt: {},
  Interrupted: {},
  SteerFailed: { message: Schema.String },
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

/** What the thread view tells the shell: a new turn started, or a thread was created for its first message. */
const StartedRun = Schema.TaggedStruct('StartedRun', { runId: Schema.String })
const ThreadCreated = Schema.TaggedStruct('ThreadCreated', { threadId: Schema.String })
const ThreadViewOut = Schema.Union([StartedRun, ThreadCreated])
type ThreadViewOut = typeof ThreadViewOut.Type

const idleStep: LiveStep = { runId: '', step: 0, text: '', calls: [] }

const LoadContext = Command.define('LoadContext', {
  messages: [Message.ReceivedContext, Message.Failed],
  execute: Effect.gen(function* () {
    const client = yield* KernelClient
    const agents = yield* client.invoke(agentsList, {}).pipe(Effect.orElseSucceed(() => []))
    const agent = agents.find(candidate => candidate.isDefault) ?? agents[0]
    return Message.ReceivedContext({ me: client.participant.id, agentId: agent?.id ?? 'default', model: agent?.model ?? '' })
  }),
})

/** The first message of a new thread names it; the thread is created before the message is sent. */
const CreateThread = Command.define('CreateThread', {
  args: { text: Schema.String },
  messages: [Message.CreatedThread, Message.Failed],
  execute: ({ text }: { readonly text: string }) =>
    KernelClient.use(client => client.invoke(threadsCreate, { title: Format.titleFrom(text) })).pipe(
      Effect.map(thread => Message.CreatedThread({ threadId: thread.id, title: thread.title, text })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const SendMessage = Command.define('SendMessage', {
  args: { threadId: Schema.String, text: Schema.String, agentId: Schema.String, model: Schema.String },
  messages: [Message.StartedRun, Message.Failed],
  execute: ({ threadId, text, agentId, model }: { readonly threadId: string; readonly text: string; readonly agentId: string; readonly model: string }) =>
    Effect.gen(function* () {
      const client = yield* KernelClient
      yield* client.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] })
      const input =
        agentId === '' ? (model === '' ? { threadId } : { threadId, model }) : model === '' ? { threadId, agent: agentId } : { threadId, agent: agentId, model }
      const run = yield* client.invoke(agentRun, input)
      return Message.StartedRun({ runId: run.runId })
    }).pipe(Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) })))),
})

/** A message sent while a turn runs joins that turn at its next model call; it never starts a second run. */
const SteerTurn = Command.define('SteerTurn', {
  args: { runId: Schema.String, text: Schema.String },
  messages: [Message.Steered, Message.SteerFailed],
  execute: ({ runId, text }: { readonly runId: string; readonly text: string }) =>
    KernelClient.use(client => client.invoke(agentSteer, { runId, text })).pipe(
      Effect.map(result => Message.Steered({ runId: result.runId, delivered: result.delivered })),
      Effect.catch(error => Effect.succeed(Message.SteerFailed({ message: describeError(error) }))),
    ),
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

const stepOf = (live: LiveStep, event: { readonly runId: string; readonly step: number }): LiveStep =>
  live.runId === event.runId && live.step === event.step ? live : { runId: event.runId, step: event.step, text: '', calls: [] }

const onAgentEvent = (model: Model, event: AgentEvent): Model => {
  switch (event._tag) {
    case 'StepStarted':
      return { ...model, live: stepOf(idleStep, event) }
    case 'TextDelta': {
      const live = stepOf(model.live, event)
      return { ...model, live: { ...live, text: `${live.text}${event.delta}` } }
    }
    case 'ToolCalled': {
      const live = stepOf(model.live, event)
      return {
        ...model,
        live: { ...live, calls: [...live.calls, { callId: event.callId, operationId: event.operationId, input: event.input }] },
        toolStatus: { ...model.toolStatus, [event.callId]: 'running' },
      }
    }
    case 'ToolFinished':
      return {
        ...model,
        toolStatus: { ...model.toolStatus, [event.callId]: event.isError ? 'failed' : 'done' },
        approvalCallId: model.approvalCallId === event.callId ? '' : model.approvalCallId,
      }
    case 'ApprovalNeeded':
      return { ...model, toolStatus: { ...model.toolStatus, [event.callId]: 'approval' }, approvalCallId: event.callId }
    case 'TurnFinished':
      return { ...model, busy: false, approvalCallId: '' }
    case 'ReasoningDelta':
    case 'Compacted':
    case 'StepFinished':
      return model
  }
}

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, ThreadViewOut, KernelClient>>(message, {
    UpdatedDraft: ({ value }) => ({ model: { ...model, draft: value } }),
    Submitted: () => {
      const text = model.draft.trim()
      if (text === '' || (model.busy && model.runId === '')) return { model }
      if (model.busy) return { model: { ...model, draft: '', error: '' }, commands: [SteerTurn({ runId: model.runId, text })] }
      const next = { ...model, draft: '', busy: true, error: '' }
      return model.threadId === ''
        ? { model: next, commands: [CreateThread({ text })] }
        : {
            model: next,
            commands: [SendMessage({ threadId: model.threadId, text, agentId: model.agent.id, model: model.agent.model })],
          }
    },
    CreatedThread: ({ threadId, title, text }) => ({
      model: { ...model, threadId, title },
      commands: [SendMessage({ threadId, text, agentId: model.agent.id, model: model.agent.model })],
      outMessage: ThreadCreated.make({ threadId }),
    }),
    StartedRun: ({ runId }) => ({ model: { ...model, runId, busy: true, error: '' }, outMessage: StartedRun.make({ runId }) }),
    Steered: ({ runId, delivered }) =>
      delivered === 'new-run'
        ? { model: { ...model, runId, busy: true, error: '' }, outMessage: StartedRun.make({ runId }) }
        : { model: { ...model, error: '' } },
    SteerFailed: ({ message: error }) => ({ model: { ...model, error } }),
    ReceivedMessages: ({ event }) =>
      event._tag === 'Snapshot'
        ? // A resumed watch snapshots only the messages after its cursor, so merge by id instead of replacing.
          { model: { ...model, messages: event.messages.reduce(upsert, model.messages), error: '' } }
        : { model: { ...model, messages: upsert(model.messages, event.message), error: '' } },
    ReceivedAgentEvent: ({ event }) => ({ model: onAgentEvent(model, event) }),
    ReceivedContext: ({ me, agentId, model: agentModel }) => ({
      model: {
        ...model,
        me,
        defaultAgent: { id: agentId, model: agentModel },
        agent: model.agent.id === '' ? { id: agentId, model: agentModel } : model.agent,
      },
    }),
    ToggledTool: ({ callId }) => ({
      model: {
        ...model,
        expanded: model.expanded.includes(callId) ? model.expanded.filter(open => open !== callId) : [...model.expanded, callId],
      },
    }),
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

const itemsOf = (model: Model) =>
  timelineItems({
    messages: model.messages,
    live: model.live,
    toolStatus: model.toolStatus,
    me: model.me,
    defaultAuthor: `agent:${model.agent.id === '' ? 'default' : model.agent.id}`,
    busy: model.busy,
  })

/** The call the run waits on, for the approval card: its tool and a one-line summary of its arguments. */
export const pendingCall = (model: Model): { readonly tool: string; readonly summary: string } | null => {
  if (model.approvalCallId === '') return null
  const row = itemsOf(model).find((item): item is ToolRow & { readonly key: string } => item._tag === 'Tool' && item.callId === model.approvalCallId)
  return row === undefined ? null : { tool: Format.toolLabel(row.tool), summary: Format.summarizeInput(row.input) }
}

const statusWords = {
  running: 'Running',
  approval: 'Waiting for approval',
  done: 'Done',
  failed: 'Failed',
  idle: 'Not run',
} satisfies Record<ToolRow['status'], string>

const toolView = (row: ToolRow & { readonly key: string }, open: boolean, h: HtmlBuilder<Message>): Html => {
  const bodyId = `tool-${row.callId}`
  return h.keyed('div')(
    row.key,
    [h.Class('tool'), h.DataAttribute('status', row.status)],
    [
      h.button(
        [h.Class('tool-head'), h.AriaExpanded(open), h.AriaControls(bodyId), h.OnClick(Message.ToggledTool({ callId: row.callId }))],
        [
          h.span([h.Class('tool-dot'), h.Title(statusWords[row.status])], [h.span([h.Class('sr-only')], [statusWords[row.status]])]),
          h.span([h.Class('tool-name')], [Format.toolLabel(row.tool)]),
          h.span([h.Class('tool-args')], [Format.summarizeInput(row.input)]),
          icon('chevron', h),
        ],
      ),
      open
        ? h.div(
            [h.Id(bodyId), h.Class('tool-body')],
            [
              h.pre([h.Class('tool-pre')], [Format.prettyJson(row.input)]),
              ...(row.result === undefined
                ? []
                : [h.pre([h.Class(row.result.isError ? 'tool-pre is-error' : 'tool-pre')], [Format.prettyJson(row.result.output)])]),
            ],
          )
        : h.div([h.Id(bodyId), h.Hidden(true)], []),
    ],
  )
}

const itemView = (model: Model, item: Item, h: HtmlBuilder<Message>): Html => {
  switch (item._tag) {
    case 'User':
      return h.keyed('div')(
        item.key,
        [h.Class('turn-user')],
        [...(item.author === undefined ? [] : [h.p([h.Class('author')], [item.author])]), h.div([h.Class('bubble')], [item.text])],
      )
    case 'Prose':
      return h.keyed('div')(
        item.key,
        [h.Class(item.live ? 'turn-agent is-live' : 'turn-agent'), ...(item.live ? [h.Id('thread-streaming'), h.AriaBusy(true)] : [])],
        [...(item.author === undefined ? [] : [h.p([h.Class('author')], [item.author])]), h.div([h.Class('prose')], markdownView(item.text, h))],
      )
    case 'Tool':
      return toolView(item, model.expanded.includes(item.callId), h)
    case 'Notice':
      return h.keyed('p')(item.key, [h.Class('notice')], [item.text])
  }
}

const timelineView = (model: Model, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Id('messages'), h.Class('timeline'), h.Role('log'), h.AriaLabel('Conversation')],
    itemsOf(model).map(item => itemView(model, item, h)),
  )

const SendStyle = Recipes.Button.style({ variant: 'icon', shape: 'square' })
const StopStyle = Recipes.Button.style({ variant: 'icon', tone: 'neutral', shape: 'square' })

const composerView = (model: Model, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('composer-wrap')],
    [
      model.error === '' ? h.p([h.Id('thread-error')], []) : h.p([h.Id('thread-error'), h.Class('inline-error'), h.Role('alert')], [model.error]),
      h.form(
        [h.Id('composer'), h.Class('composer'), h.OnSubmit(Message.Submitted())],
        [
          h.textarea([
            h.Id('message-draft'),
            h.Class('composer-input'),
            h.AriaLabel('Message'),
            h.Placeholder(model.threadId === '' ? 'Start a new thread' : 'Reply'),
            h.Rows(1),
            h.Value(model.draft),
            h.OnInput(value => Message.UpdatedDraft({ value })),
            h.OnKeyDownPreventDefault((key, modifiers) =>
              key === 'Enter' && !modifiers.shiftKey && !modifiers.altKey ? Option.some(Message.Submitted()) : Option.none(),
            ),
          ]),
          h.div(
            [h.Class('composer-bar')],
            model.busy
              ? [
                  Button.view(
                    {
                      label: 'Stop',
                      icon: icon('stop', h),
                      style: StopStyle,
                      disabled: model.runId === '',
                      onClick: Message.Interrupt(),
                      attributes: { button: [h.Id('interrupt'), h.Class('composer-action')] },
                    },
                    h,
                  ),
                  Button.view(
                    {
                      label: 'Steer',
                      icon: icon('steer', h),
                      type: 'submit',
                      style: SendStyle,
                      disabled: model.draft.trim() === '' || model.runId === '',
                      attributes: { button: [h.Id('send'), h.Class('composer-action')] },
                    },
                    h,
                  ),
                ]
              : [
                  Button.view(
                    {
                      label: 'Send',
                      icon: icon('send', h),
                      type: 'submit',
                      style: SendStyle,
                      disabled: model.draft.trim() === '',
                      attributes: { button: [h.Id('send'), h.Class('composer-action')] },
                    },
                    h,
                  ),
                ],
          ),
        ],
      ),
    ],
  )

interface Inputs {
  /** The shell draws the timeline in its scroll column and the composer under it, from one placement. */
  readonly part: 'timeline' | 'composer'
}

const view = defineView<Model, Message, Inputs>((model, inputs, h) => (inputs.part === 'timeline' ? timelineView(model, h) : composerView(model, h)))

const emptyModel: Model = {
  threadId: '',
  title: '',
  messages: [],
  draft: '',
  live: idleStep,
  toolStatus: {},
  approvalCallId: '',
  expanded: [],
  runId: '',
  busy: false,
  error: '',
  me: '',
  agent: { id: '', model: '' },
  defaultAgent: { id: '', model: '' },
}

/** The thread view as a UI contribution: `messages.watch` (resumed by the transport) plus live `agent.events`. */
export const ThreadView = Bundle.make('ThreadView', {
  Model,
  Message,
  init: () => ({ model: emptyModel, commands: [LoadContext()] }),
  update,
  subscriptions,
  view,
  helpers: {
    setAgent: (model: Model, choice: { readonly id: string; readonly model: string }) => ({ model: { ...model, agent: choice } }),
  },
})

/** The slice the shell writes when the user picks a thread (or starts one: an empty id): a fresh view, same identity. */
export const openThread = (current: Model, threadId: string, title: string, choice: { readonly id: string; readonly model: string } | undefined): Model => ({
  ...emptyModel,
  me: current.me,
  defaultAgent: current.defaultAgent,
  agent: choice ?? current.defaultAgent,
  threadId,
  title,
})

export { StartedRun, ThreadCreated }
export type ThreadViewModel = Model
