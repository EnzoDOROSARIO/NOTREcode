import { AgentEvent, agentEvents, agentInterrupt, agentRun, agentSteer, agentsList, isAgentProgress } from '@maocode/agent-loop/contracts'
import { runsList } from '@maocode/runs/contracts'
import {
  Message as ThreadMessageSchema,
  type Message as ThreadMessage,
  MessagesEvent,
  messagesList,
  messagesSend,
  messagesWatch,
  threadsCreate,
} from '@maocode/threads/contracts'
import { Effect, Option, Schema, Stream } from 'effect'
import { Command, Mount, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, phoneTargets, srOnly, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { Format } from '../format.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { directStreams, makeKeptStreams } from '../kept-streams.ts'
import { markdownView, prose } from '../markdown.ts'
import { type Item, type SteerStatus, timelineItems, timelinePage, windowItems, type ToolRow } from '../timeline.ts'
import { Attachments, maxPending, Pending, PickedFile } from './attachments.ts'
import { RecentThread, remember } from './recent-threads.ts'
import { ButtonStyles } from '../ui/button.ts'
import { scopedId } from '../id-scope.ts'

/** File reading, the picker and thumbnails load with their own chunk on first use. */
const attachmentIo = Effect.promise(() => import('./attachment-io.ts'))

const LiveToolStatus = Schema.Literals(['running', 'approval', 'done', 'failed'])

const SteerMode = Schema.Literals(['next-step', 'now'])
const SteerEntry = Schema.Struct({ state: Schema.Literals(['queued', 'delivered', 'applied']), mode: SteerMode })

const LiveStep = Schema.Struct({
  runId: Schema.String,
  step: Schema.Number,
  text: Schema.String,
  calls: Schema.Array(Schema.Struct({ callId: Schema.String, operationId: Schema.String, input: Schema.Json })),
})
type LiveStep = typeof LiveStep.Type

/** The fields of a `participants.resolve` profile the timeline draws: the author's name, kind, initials and color. */
const AuthorProfile = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(['human', 'agent', 'device', 'peer', 'service']),
  initials: Schema.String,
  color: Schema.Literals(['cobalt', 'green', 'ink']),
})

/**
 * The message authors on screen, by participant id (`participants.resolve`, at most 200 ids per call). A thread with
 * another person in it names them: an invitation guest is `guest:<invite>:<n>` in the transport and `Bea` here.
 */
const Names = Schema.Record(Schema.String, AuthorProfile)
const ResolvedProfiles = Schema.Struct({ profiles: Schema.Array(Schema.Struct({ participant: Schema.String, ...AuthorProfile.fields })) })
const decodeProfiles = Schema.decodeUnknownOption(ResolvedProfiles)

const Model = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  messages: Schema.Array(ThreadMessageSchema),
  draft: Schema.String,
  starters: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, prompt: Schema.String })),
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
  /** Delivery of the steering messages sent from this page, by message id. */
  steers: Schema.Record(Schema.String, SteerEntry),
  /** Who wrote what the timeline draws, by participant id: the label a message carries instead of a transport id. */
  names: Names,
  /** Authors whose name was asked for: a snapshot repeats the same ids, and one ask per author is enough. */
  askedNames: Schema.Array(Schema.String),
  /** Files picked, dropped or pasted, sent with the next message. */
  pending: Schema.Array(Pending),
  /** Image thumbnails of sent attachments by `artifact:` URI; `''` while loading or when unavailable. */
  thumbs: Schema.Record(Schema.String, Schema.String),
  /** Threads this panel showed, newest first: a reopened one draws them at once (`recent-threads.ts`). */
  recent: Schema.Array(RecentThread),
  /** Bumped by every open: each open reads a fresh `messages.watch` (a kept one already spent its snapshot). */
  opened: Schema.Number,
  /** Rows the timeline draws: the last `shown` (`timeline.ts` `windowItems`), "Show earlier messages" raises it. */
  shown: Schema.Number,
  /**
   * The seq to read the page before the oldest loaded message from (`messages.list` with `order: "desc"`), from the
   * snapshot's `earlier`; null when the thread's first message is loaded, so nothing is left to ask for.
   */
  earlier: Schema.NullOr(Schema.Number),
  /** The rich markdown renderer (tables, links, diagrams) loads after the page; until then the base renderer draws. */
  rich: Schema.Literals(['idle', 'ready', 'failed']),
  /**
   * Playback (`replay/player.ts`): the tab is a recording, not a live session. Its streams are read directly instead of
   * through `kept-streams.ts`, which exists to survive a live tab collection's restarts.
   */
  replay: Schema.Boolean,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  UpdatedDraft: { value: Schema.String },
  ReceivedStarters: { tasks: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, prompt: Schema.String })) },
  SelectedStarter: { id: Schema.String },
  /** "Show earlier messages" under a long thread: draw the rows the page already holds, or read the page before it. */
  ShowedEarlier: {},
  /** One page of older messages, read with `messages.list`; `next` is the cursor of the page before it. */
  ReceivedEarlier: { messages: Schema.Array(ThreadMessageSchema), next: Schema.NullOr(Schema.Number) },
  /** `correlationId`: the WebMCP call that sent it (`webmcp:page.composer.send:<n>`), carried by the kernel calls. */
  Submitted: { correlationId: Schema.optionalKey(Schema.String) },
  /** ⌘/Ctrl+Enter or the lightning button while a turn runs: interrupt it and send at once. */
  SubmittedNow: {},
  CreatedThread: { threadId: Schema.String, title: Schema.String, text: Schema.String, correlationId: Schema.String },
  StartedRun: { runId: Schema.String },
  Steered: { runId: Schema.String, delivered: Schema.String, messageId: Schema.String, mode: SteerMode },
  ReceivedMessages: { event: MessagesEvent },
  ReceivedAgentEvent: { event: AgentEvent },
  ReceivedContext: { me: Schema.String, agentId: Schema.String, model: Schema.String },
  /** `participants.resolve` answered for the authors the timeline had no profile for. */
  ReceivedNames: { profiles: Schema.Array(Schema.Struct({ participant: Schema.String, ...AuthorProfile.fields })) },
  /** The thread's most recent run, read when the view opens (a reload shows the run state it ended in). */
  ReceivedLastRun: { runId: Schema.String },
  ToggledTool: { callId: Schema.String },
  /** The rich markdown renderer loaded (or could not): the base renderer stays when it did not. */
  RichMarkdownSettled: { loaded: Schema.Boolean },
  Interrupt: {},
  Interrupted: {},
  SteerFailed: { message: Schema.String },
  Failed: { message: Schema.String },
  PickFiles: {},
  GotFiles: { files: Schema.Array(PickedFile) },
  AddedFiles: { items: Schema.Array(Pending), tooLarge: Schema.Array(Schema.String) },
  RemovedFile: { index: Schema.Number },
  LoadedThumb: { uri: Schema.String, dataUrl: Schema.String },
  /** "Share as draft" on a message: a shared draft starts from its text, linked to the thread and the message. */
  SharedAsDraft: { messageId: Schema.String, text: Schema.String },
  DraftShared: { draftId: Schema.String, title: Schema.String },
  /** `/` on an empty draft: the command list, the same one the Commands chip and ⌘K open. */
  SlashAsked: {},
})
type Message = typeof Message.Type

/** What the thread view tells the shell: a new turn started, or a thread was created for its first message. */
const StartedRun = Schema.TaggedStruct('StartedRun', { runId: Schema.String })
const ThreadCreated = Schema.TaggedStruct('ThreadCreated', { threadId: Schema.String })
/** A message was shared as a draft: the shell opens the draft's panel. */
const OpenDraft = Schema.TaggedStruct('OpenDraft', { draftId: Schema.String, title: Schema.String })
/** The composer asked for the command list: the shell draws it, not this view. */
const PaletteAsked = Schema.TaggedStruct('PaletteAsked', {})
const ThreadViewOut = Schema.Union([StartedRun, ThreadCreated, OpenDraft, PaletteAsked])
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

/** The authors the timeline draws but has no profile for: one `participants.resolve` call names them (`Bea`). */
const ResolveNames = Command.define('ResolveNames', {
  args: { ids: Schema.Array(Schema.String) },
  messages: [Message.ReceivedNames],
  execute: ({ ids }: { readonly ids: ReadonlyArray<string> }) =>
    KernelClient.use(client => client.invokeById('participants.resolve', { ids })).pipe(
      Effect.flatMap(answer => Effect.fromOption(decodeProfiles(answer))),
      Effect.map(profiles => Message.ReceivedNames({ profiles: [...profiles.profiles] })),
      Effect.match({
        // A message never loses its author because a name could not be read: the label keeps the participant id, as a
        // caret does when its profile is missing (an older server, no participants plugin, a caller that may not read
        // profiles). This decorates a message that already arrived; it reports nothing else.
        onFailure: () => Message.ReceivedNames({ profiles: [] }),
        onSuccess: message => message,
      }),
    ),
})

/** Author ids the timeline would draw that this page has neither resolved nor asked for, in one batch (≤200). */
const missingNames = (model: Model, messages: ReadonlyArray<ThreadMessage>) =>
  [
    ...new Set(messages.flatMap(message => (message.author.id in model.names || model.askedNames.includes(message.author.id) ? [] : [message.author.id]))),
  ].slice(0, 200)

/**
 * The page before the oldest loaded message. A bounded open carries `earlier` (the snapshot's oldest seq); this reads one
 * page below it, so a thread longer than the first page is walked back one frame at a time instead of arriving whole.
 */
const LoadEarlier = Command.define('LoadEarlier', {
  args: { threadId: Schema.String, cursor: Schema.Number },
  messages: [Message.ReceivedEarlier, Message.Failed],
  execute: ({ threadId, cursor }: { readonly threadId: string; readonly cursor: number }) =>
    KernelClient.use(client => client.invoke(messagesList, { thread: threadId, order: 'desc', cursor, limit: timelinePage })).pipe(
      Effect.map(page => Message.ReceivedEarlier({ messages: [...page.messages], next: page.next })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const PickFiles = Command.define('PickFiles', {
  messages: [Message.GotFiles],
  execute: attachmentIo.pipe(
    Effect.flatMap(io => io.pickFiles),
    Effect.map(files => Message.GotFiles({ files })),
  ),
})

const ReadFiles = Command.define('ReadFiles', {
  args: { files: Schema.Array(PickedFile) },
  messages: [Message.AddedFiles, Message.Failed],
  execute: ({ files }: { readonly files: ReadonlyArray<globalThis.File> }) =>
    attachmentIo.pipe(
      Effect.flatMap(io => io.readFiles(files)),
      Effect.map(read => Message.AddedFiles(read)),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: `could not read the file: ${error.reason}` }))),
    ),
})

const LoadThumb = Command.define('LoadThumb', {
  args: { uri: Schema.String },
  messages: [Message.LoadedThumb],
  execute: ({ uri }: { readonly uri: string }) =>
    attachmentIo.pipe(
      Effect.flatMap(io => io.loadThumb(uri)),
      Effect.orElseSucceed(() => ''),
      Effect.map(dataUrl => Message.LoadedThumb({ uri, dataUrl })),
    ),
})

/** Thumbnails to fetch: image attachments of `messages` not loaded or requested yet. */
const missingThumbs = (thumbs: Model['thumbs'], messages: ReadonlyArray<ThreadMessage>) => [
  ...new Set(
    messages.flatMap(message =>
      message.parts.flatMap(part => (part._tag === 'AttachmentRef' && Attachments.isImage(part.mediaType) && !(part.uri in thumbs) ? [part.uri] : [])),
    ),
  ),
]

const withThumbs = (model: Model, messages: ReadonlyArray<ThreadMessage>) => {
  const uris = missingThumbs(model.thumbs, messages)
  return {
    model: { ...model, thumbs: { ...model.thumbs, ...Object.fromEntries(uris.map(uri => [uri, ''])) } },
    commands: uris.map(uri => LoadThumb({ uri })),
  }
}

/** The first message of a new thread names it; the thread is created before the message is sent. */
/** Request options for a kernel call a WebMCP call asked for; none for the user's own. */
const correlated = (correlationId: string) => (correlationId === '' ? undefined : { correlationId })

const CreateThread = Command.define('CreateThread', {
  args: { text: Schema.String, title: Schema.String, correlationId: Schema.String },
  messages: [Message.CreatedThread, Message.Failed],
  execute: ({ text, title, correlationId }: { readonly text: string; readonly title: string; readonly correlationId: string }) =>
    KernelClient.use(client => client.invoke(threadsCreate, { title: Format.titleFrom(title) }, correlated(correlationId))).pipe(
      Effect.map(thread => Message.CreatedThread({ threadId: thread.id, title: thread.title, text, correlationId })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const SendMessage = Command.define('SendMessage', {
  args: {
    threadId: Schema.String,
    text: Schema.String,
    agentId: Schema.String,
    model: Schema.String,
    files: Schema.Array(Pending),
    correlationId: Schema.String,
  },
  messages: [Message.StartedRun, Message.Failed],
  execute: ({
    threadId,
    text,
    agentId,
    model,
    files,
    correlationId,
  }: {
    readonly threadId: string
    readonly text: string
    readonly agentId: string
    readonly model: string
    readonly files: ReadonlyArray<Pending>
    readonly correlationId: string
  }) =>
    Effect.gen(function* () {
      const client = yield* KernelClient
      const attachments = files.map(file => ({ base64: file.dataUrl, name: file.name }))
      yield* client.invoke(
        messagesSend,
        {
          thread: threadId,
          parts: text === '' ? [] : [{ _tag: 'Text', text }],
          ...(attachments.length === 0 ? {} : { attachments }),
        },
        correlated(correlationId),
      )
      const input =
        agentId === '' ? (model === '' ? { threadId } : { threadId, model }) : model === '' ? { threadId, agent: agentId } : { threadId, agent: agentId, model }
      const run = yield* client.invoke(agentRun, input, correlated(correlationId))
      return Message.StartedRun({ runId: run.runId })
    }).pipe(Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) })))),
})

/** A message sent while a turn runs joins that turn at its next model call; it never starts a second run. */
const SteerTurn = Command.define('SteerTurn', {
  args: { runId: Schema.String, text: Schema.String, mode: SteerMode, correlationId: Schema.String },
  messages: [Message.Steered, Message.SteerFailed],
  execute: ({
    runId,
    text,
    mode,
    correlationId,
  }: {
    readonly runId: string
    readonly text: string
    readonly mode: 'next-step' | 'now'
    readonly correlationId: string
  }) =>
    KernelClient.use(client => client.invoke(agentSteer, { runId, text, mode }, correlated(correlationId))).pipe(
      Effect.map(result => Message.Steered({ runId: result.runId, delivered: result.delivered, messageId: result.messageId ?? '', mode: result.mode ?? mode })),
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

/**
 * Merges a batch by id and sorts once: a snapshot of a long thread arrives as one batch, and upserting it one message
 * at a time copied and re-sorted the whole list per message (10 000 messages froze the page for 3 s).
 */
const upsertAll = (messages: ReadonlyArray<ThreadMessage>, arrived: ReadonlyArray<ThreadMessage>): ReadonlyArray<ThreadMessage> => {
  const [only] = arrived
  if (arrived.length === 1 && only !== undefined) return upsert(messages, only)
  const byId = new Map(messages.map(message => [message.id, message]))
  for (const next of arrived) byId.set(next.id, next)
  return [...byId.values()].sort((left, right) => left.seq - right.seq)
}

const steerOrder = { queued: 0, delivered: 1, applied: 2 } as const

/** Events can arrive before the steer's own answer: a state never moves back. */
const advanceSteer = (steers: Model['steers'], messageId: string, next: SteerStatus): Model['steers'] => {
  const current = steers[messageId]
  if (messageId === '' || (current !== undefined && steerOrder[current.state] >= steerOrder[next.state])) return steers
  return { ...steers, [messageId]: next }
}

/**
 * Starts a shared draft from a message (plugins/drafts): its text, with the thread and the message as references. The
 * drafts contract loads with the first share, not with the page.
 */
const ShareDraft = Command.define('ShareDraft', {
  args: { threadId: Schema.String, messageId: Schema.String, text: Schema.String },
  messages: [Message.DraftShared, Message.Failed],
  execute: (args: { readonly threadId: string; readonly messageId: string; readonly text: string }) =>
    Effect.promise(() => import('@maocode/drafts/contracts')).pipe(
      Effect.flatMap(({ draftsCreate, maxDraftCharacters }) =>
        KernelClient.use(client => {
          const text = { text: args.text.slice(0, maxDraftCharacters) }
          const linked = args.threadId === '' ? text : { ...text, thread: args.threadId }
          return client.invoke(draftsCreate, args.messageId === '' ? linked : { ...linked, message: args.messageId })
        }),
      ),
      Effect.map(created => Message.DraftShared({ draftId: created.draft.id, title: created.draft.title })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

/** The composer's `@` completion binds its field, list and keys: the page's own code loads with the composer, never with the page. */
const MentionComposer = Mount.defineStream('MentionComposer', {
  args: {},
  messages: [Message.UpdatedDraft],
  execute: ({ element }) =>
    Stream.unwrap(
      Effect.map(
        Effect.promise(() => import('./mention-composer.ts')),
        composer => composer.compose({ element, updated: Message.UpdatedDraft }),
      ),
    ),
})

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
    case 'SteerDelivery':
      return { ...model, steers: advanceSteer(model.steers, event.messageId, { state: event.state, mode: event.mode }) }
    case 'ReasoningDelta':
    case 'Compacted':
    case 'StepFinished':
      return model
  }
}

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, ThreadViewOut, KernelClient>>(message, {
    // The `@` stays the character the person typed, at the caret they typed it in: the completion reads this draft from
    // the field itself (`mention-composer.ts`), so a keystroke costs the page nothing but the draft it records.
    UpdatedDraft: ({ value }) => ({ model: { ...model, draft: value } }),
    ReceivedStarters: ({ tasks }) => ({ model: { ...model, starters: tasks } }),
    SelectedStarter: ({ id }) => ({ model: { ...model, draft: model.starters.find(task => task.id === id)?.prompt ?? model.draft } }),
    SlashAsked: () => ({ model, outMessage: PaletteAsked.make({}) }),
    RichMarkdownSettled: ({ loaded }) => ({ model: { ...model, rich: loaded ? 'ready' : 'failed' } }),
    ShowedEarlier: () => {
      // A page that already holds hidden rows draws them; once none are left, the page before it is read on demand.
      const hidden = windowItems({ items: itemsOf(model), shown: model.shown }).earlier
      if (hidden > 0 || model.earlier === null) return { model: { ...model, shown: model.shown + timelinePage } }
      return { model, commands: [LoadEarlier({ threadId: model.threadId, cursor: model.earlier })] }
    },
    SubmittedNow: () => {
      const text = model.draft.trim()
      if (text === '' || !model.busy || model.runId === '') return { model }
      return { model: { ...model, draft: '', error: '' }, commands: [SteerTurn({ runId: model.runId, text, mode: 'now', correlationId: '' })] }
    },
    Submitted: ({ correlationId: asked }) => {
      const correlationId = asked ?? ''
      const text = model.draft.trim()
      if ((text === '' && (model.busy || model.pending.length === 0)) || (model.busy && model.runId === '')) return { model }
      if (model.busy)
        return { model: { ...model, draft: '', error: '' }, commands: [SteerTurn({ runId: model.runId, text, mode: 'next-step', correlationId })] }
      // A new thread keeps its files pending until it exists; `CreatedThread` sends them.
      if (model.threadId === '')
        return {
          model: { ...model, draft: '', busy: true, error: '' },
          commands: [CreateThread({ text, title: text === '' ? (model.pending[0]?.name ?? 'Files') : text, correlationId })],
        }
      return {
        model: { ...model, draft: '', busy: true, error: '', pending: [] },
        commands: [SendMessage({ threadId: model.threadId, text, agentId: model.agent.id, model: model.agent.model, files: model.pending, correlationId })],
      }
    },
    CreatedThread: ({ threadId, title, text, correlationId }) => ({
      model: { ...model, threadId, title, pending: [] },
      commands: [SendMessage({ threadId, text, agentId: model.agent.id, model: model.agent.model, files: model.pending, correlationId })],
      outMessage: ThreadCreated.make({ threadId }),
    }),
    PickFiles: () => ({ model, commands: [PickFiles()] }),
    GotFiles: ({ files }) =>
      files.length === 0 || model.busy ? { model } : { model, commands: [ReadFiles({ files: files.slice(0, maxPending - model.pending.length) })] },
    AddedFiles: ({ items, tooLarge }) => ({
      model: {
        ...model,
        pending: [...model.pending, ...items].slice(0, maxPending),
        error: tooLarge.length === 0 ? model.error : `Too large to attach (over 20 MB): ${tooLarge.join(', ')}. Attach a smaller file.`,
      },
    }),
    RemovedFile: ({ index }) => ({ model: { ...model, pending: model.pending.filter((_, at) => at !== index) } }),
    SharedAsDraft: ({ messageId, text }) => ({ model: { ...model, error: '' }, commands: [ShareDraft({ threadId: model.threadId, messageId, text })] }),
    DraftShared: ({ draftId, title }) => ({ model, outMessage: OpenDraft.make({ draftId, title }) }),
    LoadedThumb: ({ uri, dataUrl }) => ({ model: { ...model, thumbs: { ...model.thumbs, [uri]: dataUrl } } }),
    StartedRun: ({ runId }) => ({ model: { ...model, runId, busy: true, error: '' }, outMessage: StartedRun.make({ runId }) }),
    Steered: ({ runId, delivered, messageId, mode }) => {
      const steers = advanceSteer(model.steers, messageId, { state: 'queued', mode })
      return delivered === 'new-run'
        ? { model: { ...model, runId, busy: true, error: '', steers }, outMessage: StartedRun.make({ runId }) }
        : { model: { ...model, error: '', steers } }
    },
    SteerFailed: ({ message: error }) => ({ model: { ...model, error } }),
    ReceivedMessages: ({ event }) => {
      const arrived = event._tag === 'Snapshot' ? event.messages : [event.message]
      // A resumed watch snapshots only the messages after its cursor, so merge by id instead of replacing.
      const loaded = withThumbs(
        { ...model, messages: upsertAll(model.messages, arrived), error: '', earlier: event._tag === 'Snapshot' ? (event.earlier ?? null) : model.earlier },
        arrived,
      )
      // A playback has no participants service to ask, and its archive holds no answer: it keeps the participant ids
      // the recording named. Asking would generate a message the recording never witnessed, so the run would stop as a
      // divergence (`replay/player.ts`) over a label that is only decorative.
      const nameless = loaded.model.replay ? [] : missingNames(loaded.model, arrived)
      return {
        model: { ...loaded.model, askedNames: [...loaded.model.askedNames, ...nameless] },
        commands: [...loaded.commands, ...richMarkdownFor(loaded.model, textsOf(arrived)), ...(nameless.length === 0 ? [] : [ResolveNames({ ids: nameless })])],
      }
    },
    ReceivedNames: ({ profiles }) => ({
      model: {
        ...model,
        // Merged: one answer names the authors it asked for, and an answer for another author arrives on its own.
        names: {
          ...model.names,
          ...Object.fromEntries(
            profiles.map(profile => [profile.participant, { name: profile.name, kind: profile.kind, initials: profile.initials, color: profile.color }]),
          ),
        },
      },
    }),
    ReceivedEarlier: ({ messages: older, next }) => {
      const loaded = withThumbs({ ...model, messages: upsertAll(model.messages, older), earlier: next, error: '' }, older)
      return {
        model: { ...loaded.model, shown: loaded.model.shown + timelinePage },
        commands: [...loaded.commands, ...richMarkdownFor(loaded.model, textsOf(older))],
      }
    },
    ReceivedAgentEvent: ({ event }) => ({ model: onAgentEvent(model, event) }),
    ReceivedContext: ({ me, agentId, model: agentModel }) => ({
      model: {
        ...model,
        me,
        defaultAgent: { id: agentId, model: agentModel },
        agent: model.agent.id === '' ? { id: agentId, model: agentModel } : model.agent,
      },
    }),
    ReceivedLastRun: ({ runId }) => (runId === '' || model.busy ? { model } : { model: { ...model, runId }, outMessage: StartedRun.make({ runId }) }),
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

/**
 * A thread tab's live streams outlive the tab collection's Subscription restarts (`kept-streams.ts`, plans/17 WB5):
 * opening or closing another tab restarted every tab's streams, and `agent.events` chunks sent in that gap were lost.
 */
const liveStreams = makeKeptStreams<Message>({ grace: '5 seconds' })

/** A replay reads the recorded stream itself: nothing is kept across a restart the archive never recorded. */
const readStream = (replay: boolean, key: string, source: Stream.Stream<Message, never, KernelClient>): Stream.Stream<Message, never, KernelClient> =>
  replay ? directStreams.stream(key, source) : liveStreams.stream(key, source)

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    messages: entry(
      { threadId: Schema.String, opened: Schema.Number, replay: Schema.Boolean },
      {
        modelToDependencies: model => ({ threadId: model.threadId, opened: model.opened, replay: model.replay }),
        dependenciesToStream: ({ threadId, opened, replay }) =>
          threadId === ''
            ? Stream.empty
            : readStream(
                replay,
                `messages:${threadId}:${opened}`,
                Stream.unwrap(
                  KernelClient.use(client =>
                    // A live open reads the newest page; a replay asks for exactly what its recording asked for, so an
                    // archive recorded before paging stays replayable byte for byte.
                    Effect.succeed(client.stream(messagesWatch, replay ? { thread: threadId } : { thread: threadId, tail: timelinePage })),
                  ),
                ).pipe(
                  Stream.map(event => Message.ReceivedMessages({ event })),
                  Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
                ),
              ),
      },
    ),
    agent: entry(
      { threadId: Schema.String, replay: Schema.Boolean },
      {
        modelToDependencies: model => ({ threadId: model.threadId, replay: model.replay }),
        dependenciesToStream: ({ threadId, replay }) =>
          threadId === ''
            ? Stream.empty
            : readStream(
                replay,
                `agent:${threadId}`,
                Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, { threadId })))).pipe(
                  Stream.filter(isAgentProgress),
                  Stream.map(event => Message.ReceivedAgentEvent({ event })),
                  Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
                ),
              ),
      },
    ),
    paste: entry(
      { busy: Schema.Boolean, threadId: Schema.String },
      {
        modelToDependencies: model => ({ busy: model.busy, threadId: model.threadId }),
        dependenciesToStream: ({ busy, threadId }) =>
          busy ? Stream.empty : Attachments.pasted(threadId).pipe(Stream.map(files => Message.GotFiles({ files }))),
      },
    ),
    // A reopened thread shows the state its latest run ended in; a live turn overwrites it when it starts.
    lastRun: entry(
      { threadId: Schema.String },
      {
        modelToDependencies: model => ({ threadId: model.threadId }),
        dependenciesToStream: ({ threadId }) =>
          threadId === ''
            ? Stream.empty
            : Stream.fromEffect(
                KernelClient.use(client => client.invoke(runsList, { threadId, limit: 1 })).pipe(
                  Effect.map(runs => Message.ReceivedLastRun({ runId: runs[0]?.runId ?? '' })),
                  Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
                ),
              ),
      },
    ),
  }))

/** One connection stream this view reads, named by the operation whose recorded call opens it. */
export interface RecordedStream {
  readonly operation: string
  readonly stream: Stream.Stream<Message, never, KernelClient>
}

/**
 * The thread view as a playback reads it (`replay/player.ts`): the slice a recording opens on, and the streams that
 * slice subscribes to, from the view's own Subscription definitions and the same dependencies the runtime computes. The
 * player pulls those streams by hand, so delivery order is the recording's rather than a fiber scheduler's.
 */
export const Recording = {
  /** The opening slice of a recording: a fresh view, marked so its streams are read directly (`kept-streams.ts`). */
  open: (current: Model, threadId: string, title: string, choice: { readonly id: string; readonly model: string } | undefined): Model => ({
    ...openThread(current, threadId, title, choice),
    replay: true,
  }),
  streams: (model: Model): ReadonlyArray<RecordedStream> => {
    const entries = subscriptions()
    return [
      { operation: messagesWatch.id, stream: entries.messages.dependenciesToStream(entries.messages.modelToDependencies(model)) },
      { operation: agentEvents.id, stream: entries.agent.dependenciesToStream(entries.agent.modelToDependencies(model)) },
      { operation: runsList.id, stream: entries.lastRun.dependenciesToStream(entries.lastRun.modelToDependencies(model)) },
    ]
  },
}

const itemsOf = (model: Model) =>
  timelineItems({
    messages: model.messages,
    live: model.live,
    toolStatus: model.toolStatus,
    me: model.me,
    defaultAuthor: `agent:${model.agent.id === '' ? 'default' : model.agent.id}`,
    busy: model.busy,
    steers: model.steers,
    names: new Map(Object.entries(model.names)),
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

const toolDotBase = { flex: 'none', width: '7px', height: '7px', borderRadius: 'round' } as const

const toolDots = {
  idle: css.class(toolDotBase, { backgroundColor: 'fg-subtle' }),
  done: css.class(toolDotBase, { backgroundColor: 'success' }),
  failed: css.class(toolDotBase, { backgroundColor: 'danger' }),
  approval: css.class(toolDotBase, { backgroundColor: 'warning' }),
  running: css.class(toolDotBase, { backgroundColor: 'accent', animation: 'pulse 1.4s ease-in-out infinite' }),
} satisfies Record<ToolRow['status'], string>

const styles = {
  timeline: css.class({ display: 'flex', flexDirection: 'column', gap: 2 }),
  author: css.class({ margin: 0, marginBottom: 0.25, color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  turnUser: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', alignSelf: 'flex-end', maxWidth: 'min(85%, 600px)' }),
  bubble: css.class({
    paddingBlock: 1,
    paddingInline: 1.75,
    borderRadius: 'xl',
    backgroundColor: 'bg-muted',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
  turnAgent: css.class({ minWidth: 0 }),
  /** The blinking caret after the last block of an answer that is still streaming. */
  liveCaret: css.class({
    '& > :last-child::after': {
      content: '""',
      display: 'inline-block',
      width: '7px',
      height: '1em',
      marginLeft: 0.25,
      verticalAlign: '-0.15em',
      borderRadius: 'px',
      backgroundColor: 'fg-muted',
      animation: 'pulse 1s steps(2, start) infinite',
    },
  }),
  notice: css.class({ margin: 0, color: 'fg-subtle', fontSize: 'xs', textAlign: 'center' }),
  tool: css.class({ '& + &': { marginTop: '-1.5' } }),
  toolHeadRow: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }),
  toolMeta: css.class({ flex: 'none', marginLeft: 'auto', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  turnFooter: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  share: css.class({
    alignSelf: 'flex-start',
    minHeight: '28px',
    marginTop: 0.5,
    paddingInline: 1,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    opacity: 0,
    transitionProperty: 'opacity, background-color, color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'hover',
    _groupHover: { opacity: 1 },
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { opacity: 1 },
    '[data-turn="user"] > &': { alignSelf: 'flex-end' },
    touch: { opacity: 1, minHeight: '44px' },
    phone: { opacity: 1, minHeight: '44px' },
  }),
  toolHead: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    maxWidth: '100%',
    minHeight: '32px',
    marginLeft: '-1',
    paddingBlock: 0.25,
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '& > svg': { color: 'fg-subtle', transition: 'transform 0.15s' },
    '&[aria-expanded="true"] > svg': { transform: 'rotate(90deg)' },
    phone: { minHeight: '44px' },
  }),
  toolName: css.class({ flex: 'none', color: 'fg', fontWeight: 'medium' }),
  toolArgs: css.class({ minWidth: 0, fontFamily: 'mono', fontSize: 'xs' }),
  toolBody: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    marginTop: 0.5,
    marginRight: 0,
    marginBottom: 1,
    $raw: { marginLeft: '3px' },
    paddingLeft: 2,
    borderLeftWidth: '1px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'border',
  }),
  toolPre: css.class({
    maxHeight: '320px',
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.25,
    overflow: 'auto',
    borderRadius: 'md',
    backgroundColor: 'bg-code',
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'tight',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  }),
  toolError: css.class({ color: 'danger-ink' }),
  composer: css.class({
    display: 'flex',
    alignItems: 'flex-end',
    gap: 1,
    paddingBlock: 1,
    paddingRight: 1,
    paddingLeft: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'xl',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
    // The draft has no ring of its own: the composer box carries the one focus ring (DESIGN.md, focus = accent).
    _focusWithin: { borderColor: 'fg-subtle', outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
    // A phone keeps the text full width and puts the buttons on a row under it, so a running turn's four
    // controls never squeeze the draft or push the page sideways.
    phone: { flexWrap: 'wrap', paddingLeft: 1 },
  }),
  composerInput: css.class({
    flex: 1,
    boxSizing: 'border-box',
    minHeight: '36px',
    maxHeight: '40dvh',
    phone: { order: -1, flexBasis: '100%', minHeight: '44px', paddingBlock: 1.25, paddingInline: 1 },
    paddingBlock: 0.75,
    paddingInline: 0,
    border: 0,
    outline: 'none',
    backgroundColor: 'transparent',
    color: 'inherit',
    font: 'inherit',
    lineHeight: 'tight',
    resize: 'none',
    fieldSizing: 'content',
    _placeholder: { color: 'fg-subtle' },
  }),
  composerBar: css.class({ display: 'flex', flex: 'none', alignItems: 'center', gap: 0.5, phone: { marginLeft: 'auto' } }),
  send: css.class({
    borderRadius: 'full',
    borderColor: 'transparent',
    backgroundColor: 'fg',
    color: 'bg',
    '&[aria-disabled="true"]': { backgroundColor: 'bg-muted', color: 'fg-subtle', opacity: 1 },
  }),
  interrupt: css.class({ borderRadius: 'full', borderColor: 'border-strong' }),
  steerStatus: css.class({ margin: 0, marginTop: 0.25, color: 'fg-subtle', fontSize: 'xs', '&[data-state="applied"]': { color: 'success-ink' } }),
  earlier: css.class({ display: 'flex', justifyContent: 'center' }),
}

const steerWords = {
  queued: { 'next-step': 'Queued for the next step', now: 'Interrupting' },
  delivered: { 'next-step': 'Delivered', now: 'Delivered' },
  applied: { 'next-step': 'Applied', now: 'Applied' },
} as const

const steerStatusView = (steer: SteerStatus, h: HtmlBuilder<Message>): Html =>
  h.p(
    [h.Class(styles.steerStatus), h.DataAttribute('part', 'steer-status'), h.DataAttribute('state', steer.state), h.DataAttribute('mode', steer.mode)],
    [steerWords[steer.state][steer.mode]],
  )

const toolView = (row: ToolRow & { readonly key: string }, open: boolean, meta: Html | null, h: HtmlBuilder<Message>): Html => {
  const bodyId = `tool-${row.callId}`
  const head = h.button(
    [
      h.Class(styles.toolHead),
      h.DataAttribute('part', 'tool-head'),
      h.AriaExpanded(open),
      h.AriaControls(scopedId(bodyId)),
      h.OnClick(Message.ToggledTool({ callId: row.callId })),
    ],
    [
      h.span([h.Class(toolDots[row.status]), h.Title(statusWords[row.status])], [h.span([h.Class(srOnly)], [statusWords[row.status]])]),
      h.span([h.Class(styles.toolName)], [Format.toolLabel(row.tool)]),
      h.span([h.Class(classes(styles.toolArgs, truncate))], [Format.summarizeInput(row.input)]),
      icon('chevron', h, '2xs'),
    ],
  )
  return h.keyed('div')(
    row.key,
    [h.Class(styles.tool), h.DataAttribute('part', 'tool'), h.DataAttribute('status', row.status)],
    [
      // Plugin details beside the row's head (`timeline.tool.meta`), outside its button.
      meta === null ? head : h.div([h.Class(styles.toolHeadRow)], [head, h.span([h.Class(styles.toolMeta)], [meta])]),
      open
        ? h.div(
            [h.Id(scopedId(bodyId)), h.Class(styles.toolBody), h.DataAttribute('part', 'tool-body')],
            [
              h.pre([h.Class(styles.toolPre)], [Format.prettyJson(row.input)]),
              ...(row.result === undefined
                ? []
                : [h.pre([h.Class(classes(styles.toolPre, row.result.isError && styles.toolError))], [Format.prettyJson(row.result.output)])]),
            ],
          )
        : h.div([h.Id(scopedId(bodyId)), h.Hidden(true)], []),
    ],
  )
}

/** "Share as draft" under a posted message, while the drafts plugin is on: quiet until the message is hovered or focused. */
const shareView = (messageId: string, text: string, inputs: Inputs, h: HtmlBuilder<Message>): ReadonlyArray<Html> =>
  inputs.shareDraft !== true || messageId === '' || text.trim() === ''
    ? []
    : [
        h.button(
          [
            h.Type('button'),
            h.Class(styles.share),
            h.DataAttribute('part', 'share-draft'),
            h.DataAttribute('message', messageId),
            h.OnClick(Message.SharedAsDraft({ messageId, text })),
          ],
          ['Share as draft'],
        ),
      ]

type RichMarkdown = typeof import('../markdown-rich.ts')

/** The rich renderer once its chunk has loaded: `null` until then, so every view call stays synchronous. */
let richMarkdown: RichMarkdown | null = null

/** The base renderer keeps drawing when the chunk cannot load (offline, an old build): the message is still readable. */
const LoadRichMarkdown = Command.define('LoadRichMarkdown', {
  messages: [Message.RichMarkdownSettled],
  execute: Effect.promise(() => import('../markdown-rich.ts')).pipe(
    Effect.map(module => {
      richMarkdown = module
      return Message.RichMarkdownSettled({ loaded: true })
    }),
    Effect.catch(() => Effect.succeed(Message.RichMarkdownSettled({ loaded: false }))),
  ),
})

/** Tables, links and diagram fences are what the base renderer leaves as plain text: only those load the rich chunk. */
const hasRichMarkdown = (text: string) => /\n\s*\|[^\n]*\|/u.test(text) || /\]\([^)\s]+\)/u.test(text) || text.includes('```mermaid')

const textsOf = (messages: ReadonlyArray<ThreadMessage>): ReadonlyArray<string> =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))

const richMarkdownFor = (model: Model, texts: ReadonlyArray<string>) => (model.rich === 'idle' && texts.some(hasRichMarkdown) ? [LoadRichMarkdown()] : [])

/** The rich renderer when its chunk loaded (tables, links, diagram frames), the base one until then. */
const richView = (source: string, h: HtmlBuilder<Message>): ReadonlyArray<Html> =>
  richMarkdown === null ? markdownView(source, h) : richMarkdown.markdownView(source, h)

const itemView = (model: Model, item: Item, inputs: Inputs, h: HtmlBuilder<Message>): Html | null => {
  switch (item._tag) {
    case 'User':
      return h.keyed('div')(
        item.key,
        [h.Class(classes(styles.turnUser, 'group')), h.DataAttribute('turn', 'user')],
        [
          ...(item.author === undefined ? [] : [h.p([h.Class(styles.author)], [item.author])]),
          ...(item.files.length === 0 ? [] : [Attachments.files(item.files, model.thumbs, h)]),
          ...(item.text === '' ? [] : [h.div([h.Class(styles.bubble)], [item.text])]),
          ...(item.steer === undefined ? [] : [steerStatusView(item.steer, h)]),
          ...shareView(item.messageId, item.text, inputs, h),
        ],
      )
    case 'Prose':
      return h.keyed('div')(
        item.key,
        [
          h.Class(classes(styles.turnAgent, 'group')),
          h.DataAttribute('turn', 'agent'),
          ...(item.live ? [h.Id(scopedId('thread-streaming')), h.AriaBusy(true)] : []),
        ],
        [
          ...(item.author === undefined ? [] : [h.p([h.Class(styles.author)], [item.author])]),
          h.div([h.Class(classes(prose, item.live && styles.liveCaret))], richView(item.text, h)),
          ...(item.live ? [] : shareView(item.messageId, item.text, inputs, h)),
        ],
      )
    case 'Tool': {
      const card = inputs.toolCard?.(item) ?? null
      const row = toolView(item, model.expanded.includes(item.callId), inputs.toolMeta?.(item) ?? null, h)
      return card === null ? row : h.keyed('div')(`${item.key}:card`, [], [row, card])
    }
    case 'Notice':
      return h.keyed('p')(item.key, [h.Class(styles.notice)], [item.text])
    case 'TurnEnd': {
      const footer = inputs.turnFooter?.({ runId: item.runId }) ?? null
      return footer === null ? null : h.keyed('div')(item.key, [h.Class(styles.turnFooter), h.DataAttribute('part', 'turn-footer')], [footer])
    }
  }
}

const timelineView = (model: Model, inputs: Inputs, h: HtmlBuilder<Message>): Html => {
  const visible = windowItems({ items: itemsOf(model), shown: model.shown })
  const earlier =
    visible.earlier === 0 && model.earlier === null
      ? []
      : [
          h.keyed('div')(
            'earlier',
            [h.Class(classes(styles.earlier, phoneTargets))],
            [
              Button.view(
                {
                  label: 'Show earlier messages',
                  style: ButtonStyles.secondarySm,
                  onClick: Message.ShowedEarlier(),
                  attributes: { button: [h.Id(scopedId('timeline-earlier'))] },
                },
                h,
              ),
            ],
          ),
        ]
  return h.div(
    [h.Id(scopedId('messages')), h.Class(styles.timeline), h.Role('log'), h.AriaLabel('Conversation')],
    [...earlier, ...visible.items.map(item => itemView(model, item, inputs, h))],
  )
}

const IconSquareStyle = ButtonStyles.iconSquare

/**
 * The thread's shared composer: a shim that loads presence on mount, and the CRDT binder (drafts + Yjs) only once two
 * people watch (plan invite-collab C7/H1), so the first load pays neither.
 */
const SharedComposer = Mount.defineStream('SharedComposer', {
  args: { threadId: Schema.String },
  messages: [Message.UpdatedDraft],
  execute: ({ element, threadId }) =>
    Stream.unwrap(
      Effect.map(
        Effect.promise(() => import('./composer-presence.ts')),
        gate => gate.compose({ element, threadId, updated: Message.UpdatedDraft }),
      ),
    ),
})

/**
 * The empty thread's starter tasks, an empty host above the composer: `starter-tasks.ts` loads with this mount, reads
 * `starters.list` and draws the rows, so the page carries neither the contract nor a row until an empty thread exists
 * (VISION §2.14). The shell leaves the host out while the first-run card shows, keeping the page to one prompt (§2.13).
 */
const StarterTasks = Mount.defineStream('StarterTasks', {
  args: {},
  messages: [Message.ReceivedStarters, Message.SelectedStarter],
  execute: ({ element }) =>
    Stream.unwrap(
      Effect.map(
        Effect.promise(() => import('./starter-tasks.ts')),
        starter =>
          starter.tasks<ReturnType<typeof Message.ReceivedStarters> | ReturnType<typeof Message.SelectedStarter>>({
            element,
            received: Message.ReceivedStarters,
            selected: Message.SelectedStarter,
          }),
      ),
    ),
})

/**
 * The composer's `@` completion: this empty host is all the page draws of it (`mention-composer.ts` mounts there and
 * fills it while a mention is open), so the rows, the grammar and the keys cost the first load nothing.
 */
const composerView = (model: Model, inputs: Inputs, h: HtmlBuilder<Message>): Html =>
  h.div(
    [],
    [
      model.error === '' ? null : h.p([h.Id(scopedId('thread-error')), h.Class(inlineError), h.Role('alert')], [model.error]),
      // The starter tasks wait while the first-run card is the empty page's prompt (VISION §2.13).
      inputs.showStarters === true && model.threadId === '' && model.messages.length === 0 ? h.div([h.OnMount(StarterTasks({}))], []) : null,
      Attachments.tray(model.pending, index => Message.RemovedFile({ index }), h),
      h.div(
        [
          h.DataAttribute('part', 'mentions'),
          h.DataAttribute('thread', model.threadId),
          h.DataAttribute('menuId', scopedId('mentions')),
          h.OnMount(MentionComposer({})),
        ],
        [],
      ),
      h.form(
        [
          h.Id(scopedId('composer')),
          h.DataAttribute('part', 'composer'),
          h.Class(styles.composer),
          h.OnSubmit(Message.Submitted({})),
          h.AllowDrop(),
          h.OnDropFiles(files => Message.GotFiles({ files })),
        ],
        [
          Button.view(
            {
              label: 'Attach files',
              icon: icon('attach', h, '2xs'),
              style: IconSquareStyle,
              disabled: model.busy || model.pending.length >= maxPending,
              onClick: Message.PickFiles(),
              attributes: { button: [h.Id(scopedId('attach')), h.Class(classes(styles.interrupt, phoneTargets))] },
            },
            h,
          ),
          inputs.accessories?.() ?? null,
          h.textarea([
            h.Id(scopedId('message-draft')),
            h.Class(styles.composerInput),
            h.AriaLabel('Message'),
            h.Placeholder(model.threadId === '' ? 'Start a new thread' : 'Reply'),
            h.Rows(1),
            h.Value(model.draft),
            h.OnInput(value => Message.UpdatedDraft({ value })),
            h.OnKeyDownPreventDefault((key, modifiers) => {
              const plain = !modifiers.shiftKey && !modifiers.altKey && !modifiers.metaKey && !modifiers.ctrlKey
              // `/` on an empty composer opens the command list (a command typed mid-sentence keeps typing).
              if (key === '/' && model.draft === '' && plain) return Option.some(Message.SlashAsked({}))
              if (key !== 'Enter' || modifiers.shiftKey || modifiers.altKey) return Option.none()
              return Option.some(model.busy && (modifiers.metaKey || modifiers.ctrlKey) ? Message.SubmittedNow() : Message.Submitted({}))
            }),
          ]),
          // Keyed by thread: the mount starts when a thread opens and restarts when another one shows, and its element is
          // the caret overlay's container (the shared-draft binder draws the other people's carets there).
          model.threadId === ''
            ? null
            : h.keyed('div')(
                model.threadId,
                [h.DataAttribute('part', 'composer-cursors'), h.AriaHidden(true), h.OnMount(SharedComposer({ threadId: model.threadId }))],
                [],
              ),
          h.div(
            [h.Class(classes(styles.composerBar, phoneTargets))],
            model.busy
              ? [
                  Button.view(
                    {
                      label: 'Stop',
                      icon: icon('stop', h, '2xs'),
                      style: IconSquareStyle,
                      disabled: model.runId === '',
                      onClick: Message.Interrupt(),
                      attributes: { button: [h.Id(scopedId('interrupt')), h.Class(styles.interrupt)] },
                    },
                    h,
                  ),
                  Button.view(
                    {
                      label: 'Interrupt and send now (⌘/Ctrl+Enter)',
                      icon: icon('now', h, '2xs'),
                      style: IconSquareStyle,
                      disabled: model.draft.trim() === '' || model.runId === '',
                      onClick: Message.SubmittedNow(),
                      attributes: { button: [h.Id(scopedId('steer-now')), h.Class(styles.interrupt)] },
                    },
                    h,
                  ),
                  Button.view(
                    {
                      label: 'Steer at the next step (Enter)',
                      icon: icon('steer', h),
                      type: 'submit',
                      style: IconSquareStyle,
                      disabled: model.draft.trim() === '' || model.runId === '',
                      attributes: { button: [h.Id(scopedId('send')), h.Class(styles.send)] },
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
                      style: IconSquareStyle,
                      disabled: model.draft.trim() === '' && model.pending.length === 0,
                      attributes: { button: [h.Id(scopedId('send')), h.Class(styles.send)] },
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
  /** Plugin cards under a tool row (`timeline.card:<tool>`), drawn by the shell; `null` when nothing is contributed. */
  readonly toolCard?: (row: { readonly tool: string; readonly callId: string }) => Html
  /** Plugin details beside a tool row's head (`timeline.tool.meta`); `null` when nothing is contributed. */
  readonly toolMeta?: (row: { readonly tool: string; readonly callId: string }) => Html | null
  /** Plugin lines after a finished agent turn (`timeline.turn.footer`); `null` when nothing is contributed. */
  readonly turnFooter?: (turn: { readonly runId: string }) => Html | null
  /** Plugin controls beside Attach (`thread.composer.accessories`). */
  readonly accessories?: () => Html | null
  /** The drafts plugin is on: each posted message offers "Share as draft". */
  readonly shareDraft?: boolean
  /** The shell drew no first-run card: an empty thread may offer its starter tasks (one prompt at a time). */
  readonly showStarters?: boolean
}

const view = defineView<Model, Message, Inputs>((model, inputs, h) =>
  inputs.part === 'timeline' ? timelineView(model, inputs, h) : composerView(model, inputs, h),
)

const emptyModel: Model = {
  threadId: '',
  title: '',
  messages: [],
  draft: '',
  starters: [],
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
  steers: {},
  names: {},
  askedNames: [],
  pending: [],
  thumbs: {},
  recent: [],
  opened: 0,
  shown: timelinePage,
  earlier: null,
  rich: 'idle',
  replay: false,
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
export const openThread = (current: Model, threadId: string, title: string, choice: { readonly id: string; readonly model: string } | undefined): Model => {
  const recent = remember({ recent: current.recent, left: { threadId: current.threadId, messages: current.messages, thumbs: current.thumbs } })
  const shown = recent.find(entry => entry.threadId === threadId)
  return {
    ...emptyModel,
    messages: shown?.messages ?? [],
    thumbs: shown?.thumbs ?? {},
    recent,
    opened: current.opened + 1,
    me: current.me,
    defaultAgent: current.defaultAgent,
    agent: choice ?? current.defaultAgent,
    threadId,
    title,
  }
}

export { Message as ThreadViewMessage, StartedRun, ThreadCreated }
export type ThreadViewModel = Model
