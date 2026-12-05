import { defineOperation } from '@maocode/kernel'
import { Effect, Schema, type Scope } from 'effect'

/** A chat request this installation will not do as asked; `hint` is the one next step, in the user's words. */
export class ChatBridgeRefused extends Schema.TaggedError<ChatBridgeRefused>()('ChatBridgeRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The chat platform failed a call (unreachable, a missing permission, a refused token); `hint` names the repair. */
export class ChatAdapterFailed extends Schema.TaggedError<ChatAdapterFailed>()('ChatAdapterFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The bridge's own tables could not be read or written. */
export class ChatBridgeStorageFailed extends Schema.TaggedError<ChatBridgeStorageFailed>()('ChatBridgeStorageFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** A connector's state as `chatBridge.status` reports it: no ids of people, no message text, never a credential. */
export const ChatConnection = Schema.Struct({
  platform: Schema.String,
  state: Schema.Literals(['connecting', 'ready', 'refused', 'unconfigured']),
  /** The bot's own name once the platform accepted it. */
  bot: Schema.NullOr(Schema.String),
  /** Where new mirrors open: the server and channel ids the installation configured. */
  guild: Schema.NullOr(Schema.String),
  channel: Schema.NullOr(Schema.String),
  /** What went wrong and the one repair, when the state is not `ready`. */
  problem: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
})
export type ChatConnection = typeof ChatConnection.Type

/** One message a person typed in a mirrored chat thread, as the adapter decoded it. */
export interface ChatInbound {
  readonly id: string
  /** The platform's id of the thread it was posted in. */
  readonly place: string
  readonly authorId: string
  readonly authorName: string
  readonly text: string
}

/**
 * One chat platform, as the bridge sees it: open a thread, post one line into it, listen for people's messages. Each
 * `chat-<platform>` package builds one; the bridge holds no platform types, tokens or sockets.
 */
export interface ChatAdapter {
  readonly platform: string
  readonly openThread: (input: { readonly name: string }) => Effect.Effect<{ readonly place: string; readonly url: string }, ChatAdapterFailed>
  readonly post: (input: { readonly place: string; readonly text: string }) => Effect.Effect<{ readonly id: string }, ChatAdapterFailed>
  /** Runs until the scope closes, handing each person's message to `onMessage`; reconnects on its own. */
  readonly listen: (onMessage: (message: ChatInbound) => Effect.Effect<void>) => Effect.Effect<void, never, Scope.Scope>
  readonly connection: Effect.Effect<ChatConnection>
}

/** An adapter for an installation that enabled the bridge without configuring a platform: every call says how to. */
export const unconfiguredAdapter = (input: { readonly problem: string; readonly hint: string }): ChatAdapter => {
  const hint = input.hint
  const refused = Effect.fail(new ChatAdapterFailed({ message: input.problem, hint }))
  return {
    platform: 'none',
    openThread: () => refused,
    post: () => refused,
    listen: () => Effect.void,
    connection: Effect.succeed({ platform: 'none', state: 'unconfigured', bot: null, guild: null, channel: null, problem: input.problem, hint }),
  }
}

/** One maocode thread mirrored into one chat thread. */
export const ChatBinding = Schema.Struct({
  thread: Schema.String,
  platform: Schema.String,
  /** The platform's id of the mirrored thread. */
  place: Schema.String,
  /** A link that opens the chat thread. */
  url: Schema.String,
  name: Schema.String,
  createdBy: Schema.String,
  createdAt: Schema.Int,
})
export type ChatBinding = typeof ChatBinding.Type

const errors = Schema.Union([ChatBridgeRefused, ChatAdapterFailed, ChatBridgeStorageFailed])

export const chatBridgeBind = defineOperation({
  id: 'chatBridge.bind',
  kind: 'mutation',
  description:
    'Mirror a maocode thread into a new thread of the configured chat channel (Discord): its messages are posted there, and what people write there is added to the maocode thread as a message, without starting a turn. Idempotent: a thread already mirrored returns its binding. Runs only when the user asked.',
  input: Schema.Struct({
    thread: Schema.NonEmptyString.annotate({ description: 'The maocode thread to mirror.' }),
    name: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'The chat thread’s name; defaults to the maocode thread’s title.' })),
  }),
  output: Schema.Struct({ binding: ChatBinding, created: Schema.Boolean }),
  error: errors,
})

export const chatBridgeBindings = defineOperation({
  id: 'chatBridge.bindings',
  kind: 'query',
  description: 'The maocode threads mirrored into chat, each with its chat thread link. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Struct({ bindings: Schema.Array(ChatBinding) }),
  error: ChatBridgeStorageFailed,
})

export const chatBridgeUnbind = defineOperation({
  id: 'chatBridge.unbind',
  kind: 'mutation',
  description:
    'Stop mirroring a maocode thread: nothing more is posted either way, and the chat thread keeps its history. Without `confirm: true` it only previews which binding it would end. Runs only when the user asked.',
  input: Schema.Struct({
    thread: Schema.NonEmptyString.annotate({ description: 'The mirrored maocode thread.' }),
    confirm: Schema.optionalKey(Schema.Boolean.annotate({ description: 'True ends the mirror; absent or false previews it.' })),
  }),
  output: Schema.Struct({ binding: Schema.NullOr(ChatBinding), removed: Schema.Boolean }),
  error: errors,
})

export const chatBridgeStatus = defineOperation({
  id: 'chatBridge.status',
  kind: 'query',
  description:
    'Whether the chat bridge is connected (bot name, configured server and channel), how many threads it mirrors, and the repair when it is not connected. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Struct({ connection: ChatConnection, bindings: Schema.Int }),
  error: ChatBridgeStorageFailed,
})

/**
 * The listener: hold the chat platform connection and add people's replies to their mirrored threads until interrupted.
 * Internal: `mao serve` runs it, so a one-shot CLI call never opens a second connection.
 */
export const chatBridgeServe = defineOperation({
  id: 'chatBridge.serve',
  kind: 'stream',
  description:
    'Hold the chat platform connection and add replies from mirrored chat threads to their maocode threads until interrupted. Internal: the server profile runs it.',
  input: Schema.Struct({}),
  output: ChatConnection,
})

export const operations = [chatBridgeBind, chatBridgeBindings, chatBridgeUnbind, chatBridgeStatus, chatBridgeServe] as const

/** The typed part an inbound chat message carries next to its text: who wrote it, where, under which platform id. */
export const chatInboundExtension = 'chat-bridge.inbound'
