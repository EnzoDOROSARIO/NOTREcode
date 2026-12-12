import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { runsList } from '@notrecode/runs/contracts'
import { messagesSend, messagesWatch, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Stream } from 'effect'
import { chatBridgeBind, chatBridgeBindings, chatBridgeStatus, chatBridgeUnbind } from '../src/index.ts'
import { messagesOf, serving, session as sessionWith, textOf } from './harness.ts'

const session: <A, E>(use: Parameters<typeof sessionWith<A, E>>[1]) => ReturnType<typeof sessionWith<A, E>> = use => sessionWith({}, use)

/** Real SQLite boots and a scripted turn: the 10 s default leaves no room for a cold runtime on a loaded machine. */
const timeout = 20_000

describe('chat bridge mirror', () => {
  it.live(
    'opens one chat thread per notrecode thread, named as asked, and binding again returns the same one',
    () =>
      session(({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the parser' })
          const first = yield* kernel.invoke(chatBridgeBind, { thread: thread.id, name: 'notrecode test 2026-12-05' })
          assert.isTrue(first.created)
          assert.deepInclude(first.binding, {
            thread: thread.id,
            platform: 'discord',
            place: 'place-1',
            guild: 'guild-1',
            name: 'notrecode test 2026-12-05',
            createdBy: 'owner',
          })
          const header = yield* chat.nextPost
          assert.strictEqual(header.place, 'place-1')
          assert.include(header.text, 'Fix the parser')
          const again = yield* kernel.invoke(chatBridgeBind, { thread: thread.id })
          assert.isFalse(again.created)
          assert.deepStrictEqual(
            chat.opened.map(each => each.name),
            ['notrecode test 2026-12-05'],
            'no second chat thread',
          )
          assert.strictEqual(chat.listeners(), 0, 'binding opens no connection: only `chatBridge.serve` (notre serve) listens')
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
    'says who starts the agent once per channel: the next mirror there opens with the short line',
    () =>
      session(({ kernel, chat }) =>
        Effect.gen(function* () {
          const first = yield* kernel.invoke(threadsCreate, { title: 'Fix the parser' })
          yield* kernel.invoke(chatBridgeBind, { thread: first.id })
          assert.strictEqual(
            (yield* chat.nextPost).text,
            'Mirroring the NOTREcode thread “Fix the parser”. Replies here are added to it; only the people this installation lets prompt start the agent.',
          )
          const second = yield* kernel.invoke(threadsCreate, { title: 'Ship it' })
          yield* kernel.invoke(chatBridgeBind, { thread: second.id })
          assert.strictEqual((yield* chat.nextPost).text, 'Mirroring the NOTREcode thread “Ship it”.')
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
    'adds a person’s chat reply to the NOTREcode thread once, starts no turn, and never echoes it back',
    () =>
      session(({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the parser' })
          yield* kernel.invoke(chatBridgeBind, { thread: thread.id })
          yield* chat.nextPost
          yield* serving(kernel)
          const reply = { id: 'd-1', place: 'place-1', guild: 'guild-1', authorId: 'discord-guest', authorName: 'astahmer', text: 'looks good, ship it' }
          yield* chat.say({ id: 'd-0', place: 'place-elsewhere', guild: 'guild-1', authorId: 'discord-guest', authorName: 'astahmer', text: 'not a mirror' })
          yield* chat.say(reply)
          yield* chat.say(reply)
          // A marker after the replay: once it lands, every earlier inbound message was handled.
          yield* chat.say({ id: 'd-2', place: 'place-1', guild: 'guild-1', authorId: 'discord-guest', authorName: 'astahmer', text: 'marker' })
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
            data: { platform: 'discord', place: 'place-1', messageId: 'd-1', authorId: 'discord-guest', authorName: 'astahmer' },
          })
          const runs = yield* kernel.invoke(runsList, { threadId: thread.id, kind: 'agent.turn' })
          assert.strictEqual(runs.length, 0, 'a guest’s chat reply starts no turn')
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
          yield* chat.say({ id: 'd-9', place: 'place-1', guild: 'guild-1', authorId: 'discord-guest', authorName: 'astahmer', text: 'still there?' })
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
