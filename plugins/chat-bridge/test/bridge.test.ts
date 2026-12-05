import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin, agentRun } from '@maocode/agent-loop'
import { CurrentInvocation, Kernel, type KernelShape } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { modelsPlugin, scriptedModels } from '@maocode/models'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { runsList } from '@maocode/runs/contracts'
import { type Message, messagesList, messagesSend, messagesWatch, threadsCreate } from '@maocode/threads/contracts'
import { ConfigProvider, Deferred, Effect, FileSystem, Layer, Path, Queue, Schema, type Scope, Stream } from 'effect'
import {
  chatBridgeBind,
  chatBridgeBindings,
  chatBridgeServe,
  chatBridgeStatus,
  chatBridgeUnbind,
  type ChatAdapter,
  type ChatInbound,
  chatBridgePlugin,
} from '../src/index.ts'

const NoConfig = Schema.Struct({})

/**
 * A chat platform in memory: every thread opened and every line posted is recorded (and signalled, so a test waits on
 * the post rather than a clock), and `say` hands the bridge a person's message as the platform's listener would.
 */
const recordingAdapter = Effect.gen(function* () {
  const opened: Array<string> = []
  const posts: Array<{ readonly place: string; readonly text: string }> = []
  const posted = yield* Queue.unbounded<{ readonly place: string; readonly text: string }>()
  const inbound = yield* Queue.unbounded<ChatInbound>()
  let listeners = 0
  const adapter: ChatAdapter = {
    platform: 'discord',
    openThread: input =>
      Effect.sync(() => {
        opened.push(input.name)
        return { place: `place-${opened.length}`, url: `https://chat.test/place-${opened.length}` }
      }),
    post: input =>
      Effect.gen(function* () {
        posts.push(input)
        yield* Queue.offer(posted, input)
        return { id: `post-${posts.length}` }
      }),
    listen: onMessage =>
      Effect.suspend(() => {
        listeners++
        return Queue.take(inbound).pipe(Effect.flatMap(onMessage), Effect.forever, Effect.forkScoped, Effect.asVoid)
      }),
    connection: Effect.succeed({ platform: 'discord', state: 'ready', bot: 'maobot', guild: 'guild-1', channel: 'channel-1', problem: null, hint: null }),
  }
  return {
    adapter,
    opened,
    posts,
    listeners: () => listeners,
    nextPost: Queue.take(posted).pipe(Effect.timeout('6 seconds')),
    say: (message: ChatInbound) => Queue.offer(inbound, message),
  }
})

type Recording = Effect.Success<typeof recordingAdapter>

/** One process on a scratch home: the local runtime, a scripted model that answers "parser fixed", and the bridge. */
const session = <A, E>(use: (input: { readonly kernel: KernelShape; readonly chat: Recording }) => Effect.Effect<A, E, Kernel | Scope.Scope>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-chat-bridge-' }), 'home')
    const chat = yield* recordingAdapter
    const runtime = local({
      project: null,
      pluginLoad: 'off',
      builtins: [
        ...builtinPlugins.filter(entry => entry.id !== 'chat-bridge'),
        builtin({
          id: 'models',
          description: 'Scripted models.',
          enabledByDefault: true,
          config: NoConfig,
          plugins: () => [modelsPlugin(), scriptedModels({ turns: [() => ({ text: ['parser fixed'] })], repeat: true })],
        }),
        builtin({
          id: 'agent-loop',
          description: 'Native agent loop.',
          enabledByDefault: true,
          config: NoConfig,
          plugins: () => [
            agentLoopPlugin({ defaultModel: 'scripted/default', agents: [{ id: 'default', systemPrompt: 'You are agent default.', tools: [] }] }),
          ],
        }),
      ],
      plugins: [chatBridgePlugin({ adapter: chat.adapter })],
    })
    const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: home } })))
    return yield* Effect.gen(function* () {
      return yield* use({ kernel: yield* Kernel, chat })
    }).pipe(Effect.provideService(CurrentInvocation, human('owner', { correlationId: 'test' })), Effect.provide(runtime.pipe(Layer.provide(environment))))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** What `mao serve` does: open the listener, and resolve once it reported its first connection state. */
const serving = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>()
    yield* kernel.stream(chatBridgeServe, {}).pipe(
      Stream.runForEach(() => Deferred.succeed(started, undefined)),
      Effect.forkScoped,
    )
    yield* Deferred.await(started).pipe(Effect.timeout('4 seconds'))
  })

const textOf = (message: Message) => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')
const messagesOf = (kernel: KernelShape, thread: string) => Effect.map(kernel.invoke(messagesList, { thread, limit: 100 }), page => page.messages)

/** Real SQLite boots and a scripted turn: the 10 s default leaves no room for a cold runtime on a loaded machine. */
const timeout = 20_000

describe('chat bridge mirror', () => {
  it.live(
    'opens one chat thread per maocode thread, named as asked, and binding again returns the same one',
    () =>
      session(({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the parser' })
          const first = yield* kernel.invoke(chatBridgeBind, { thread: thread.id, name: 'maocode test 2026-12-05' })
          assert.isTrue(first.created)
          assert.deepInclude(first.binding, { thread: thread.id, platform: 'discord', place: 'place-1', name: 'maocode test 2026-12-05', createdBy: 'owner' })
          const header = yield* chat.nextPost
          assert.strictEqual(header.place, 'place-1')
          assert.include(header.text, 'Fix the parser')
          const again = yield* kernel.invoke(chatBridgeBind, { thread: thread.id })
          assert.isFalse(again.created)
          assert.deepStrictEqual(chat.opened, ['maocode test 2026-12-05'], 'no second chat thread')
          assert.strictEqual(chat.listeners(), 0, 'binding opens no connection: only `chatBridge.serve` (mao serve) listens')
          const listed = yield* kernel.invoke(chatBridgeBindings, {})
          assert.deepStrictEqual(
            listed.bindings.map(binding => binding.thread),
            [thread.id],
          )
        }),
      ),
    timeout,
  )

  it.live(
    'posts the person’s message and the agent’s answer into the chat thread, in order, text only',
    () =>
      session(({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the parser' })
          yield* kernel.invoke(chatBridgeBind, { thread: thread.id })
          yield* chat.nextPost
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'fix it please' }] })
          yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          const asked = yield* chat.nextPost
          const answered = yield* chat.nextPost
          assert.strictEqual(asked.place, 'place-1')
          assert.include(asked.text, 'owner')
          assert.include(asked.text, 'fix it please')
          assert.include(answered.text, 'parser fixed')
        }),
      ),
    timeout,
  )

  it.live(
    'adds a person’s chat reply to the maocode thread once, starts no turn, and never echoes it back',
    () =>
      session(({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the parser' })
          yield* kernel.invoke(chatBridgeBind, { thread: thread.id })
          yield* chat.nextPost
          yield* serving(kernel)
          const reply = { id: 'd-1', place: 'place-1', authorId: 'discord-owner', authorName: 'astahmer', text: 'looks good, ship it' }
          yield* chat.say({ id: 'd-0', place: 'place-elsewhere', authorId: 'discord-owner', authorName: 'astahmer', text: 'not a mirror' })
          yield* chat.say(reply)
          yield* chat.say(reply)
          // A marker after the replay: once it lands, every earlier inbound message was handled.
          yield* chat.say({ id: 'd-2', place: 'place-1', authorId: 'discord-owner', authorName: 'astahmer', text: 'marker' })
          yield* kernel.stream(messagesWatch, { thread: thread.id }).pipe(
            Stream.filter(event =>
              event._tag === 'Delta'
                ? textOf(event.message).includes('marker')
                : event._tag === 'Snapshot' && event.messages.some(message => textOf(message).includes('marker')),
            ),
            Stream.runHead,
            Effect.timeout('6 seconds'),
          )
          const landed = yield* messagesOf(kernel, thread.id)
          const fromChat = landed.filter(message => message.author.id === 'chat-bridge')
          assert.deepStrictEqual(
            fromChat.map(textOf),
            ['astahmer (Discord): looks good, ship it', 'astahmer (Discord): marker'],
            'the replay is added once and the other place not at all',
          )
          const extension = fromChat[0]?.parts.find(part => part._tag === 'Extension')
          assert.deepStrictEqual(extension, {
            _tag: 'Extension',
            kind: 'chat-bridge.inbound',
            data: { platform: 'discord', place: 'place-1', messageId: 'd-1', authorId: 'discord-owner', authorName: 'astahmer' },
          })
          const runs = yield* kernel.invoke(runsList, { threadId: thread.id, kind: 'agent.turn' })
          assert.strictEqual(runs.length, 0, 'a chat reply starts no turn: running the agent stays the owner’s decision')
          assert.deepStrictEqual(chat.posts.length, 1, 'only the header was posted: nothing from chat came back')
        }),
      ),
    timeout,
  )

  it.live(
    'previews an unbind without confirm, ends the mirror with it, and keeps the chat thread',
    () =>
      session(({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the parser' })
          yield* kernel.invoke(chatBridgeBind, { thread: thread.id })
          yield* chat.nextPost
          yield* serving(kernel)
          const preview = yield* kernel.invoke(chatBridgeUnbind, { thread: thread.id })
          assert.isFalse(preview.removed)
          assert.strictEqual(preview.binding?.place, 'place-1')
          assert.strictEqual((yield* kernel.invoke(chatBridgeBindings, {})).bindings.length, 1, 'a preview changes nothing')
          const ended = yield* kernel.invoke(chatBridgeUnbind, { thread: thread.id, confirm: true })
          assert.isTrue(ended.removed)
          const closing = yield* chat.nextPost
          assert.include(closing.text, 'no longer mirrored')
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'after the end' }] })
          yield* chat.say({ id: 'd-9', place: 'place-1', authorId: 'discord-owner', authorName: 'astahmer', text: 'still there?' })
          const status = yield* kernel.invoke(chatBridgeStatus, {})
          assert.strictEqual(status.bindings, 0)
          assert.strictEqual(status.connection.state, 'ready')
          assert.strictEqual(chat.posts.length, 2, 'header and closing line only')
          const fromChat = (yield* messagesOf(kernel, thread.id)).filter(message => message.author.id === 'chat-bridge')
          assert.strictEqual(fromChat.length, 0)
        }),
      ),
    timeout,
  )
})
