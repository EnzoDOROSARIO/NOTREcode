import { assert, describe, it } from '@effect/vitest'
import { runsList } from '@notrecode/runs/contracts'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { messagesSend, messagesWatch, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Stream } from 'effect'
import { chatBridgeBind, chatBridgePause, chatBridgeResume, chatBridgeStatus } from '../src/index.ts'
import { serving, session, textOf } from './harness.ts'

const owner = 'discord-owner'
const timeout = 20_000

/** Resolves once a message holding `text` is in the thread: inbound messages are handled in order. */
const landed = (kernel: KernelShape, thread: string, text: string) =>
  kernel.stream(messagesWatch, { thread }).pipe(
    Stream.filter(event =>
      event._tag === 'Delta' ? textOf(event.message).includes(text) : event._tag === 'Snapshot' && event.messages.some(each => textOf(each).includes(text)),
    ),
    Stream.runHead,
    Effect.timeout('6 seconds'),
  )

const say = (input: { readonly id: string; readonly place: string; readonly text: string }) => ({
  id: input.id,
  place: input.place,
  guild: input.place === 'place-2' ? 'guild-9' : 'guild-1',
  authorId: owner,
  authorName: owner,
  text: input.text,
})

describe('pausing the bridge’s answers', () => {
  it.live(
    'pauses one thread: its messages are still recorded but start no turn and nothing is posted, until it is resumed',
    () =>
      session({}, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = (yield* kernel.invoke(threadsCreate, { title: 'Pausing' })).id
          yield* kernel.invoke(chatBridgeBind, { thread })
          yield* chat.nextPost
          yield* serving(kernel)

          const paused = yield* kernel.invoke(chatBridgePause, { thread })
          assert.deepInclude(paused.pause, { scope: 'thread', target: thread, pausedBy: 'owner', until: null })
          assert.strictEqual(paused.mirrors, 1)
          const line = yield* chat.nextPost
          assert.strictEqual(line.place, 'place-1')
          assert.include(line.text, 'paused by owner until resumed')

          yield* chat.say(say({ id: 'd-1', place: 'place-1', text: 'while paused' }))
          yield* landed(kernel, thread, 'while paused')
          yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'written in NOTREcode while paused' }] })
          assert.strictEqual((yield* kernel.invoke(runsList, { threadId: thread, kind: 'agent.turn' })).length, 0, 'a paused mirror starts no turn')
          const status = yield* kernel.invoke(chatBridgeStatus, {})
          assert.deepStrictEqual(
            status.pauses.map(each => ({ scope: each.scope, target: each.target })),
            [{ scope: 'thread', target: thread }],
          )

          const resumed = yield* kernel.invoke(chatBridgeResume, { thread })
          assert.strictEqual(resumed.resumed?.target, thread)
          assert.include((yield* chat.nextPost).text, 'resumed by owner')
          yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'after the pause' }] })
          assert.include((yield* chat.nextPost).text, 'after the pause', 'what notrecode wrote while paused stays in NOTREcode')
          assert.deepStrictEqual((yield* kernel.invoke(chatBridgeStatus, {})).pauses, [])
          yield* chat.say(say({ id: 'd-2', place: 'place-1', text: 'answer me' }))
          assert.include((yield* chat.nextPost).text, 'parser fixed')
        }),
      ),
    timeout,
  )

  it.live(
    'pauses a channel or everything; a pause for a while ends on its own; a bad request names the repair',
    () =>
      session({}, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const first = (yield* kernel.invoke(threadsCreate, { title: 'First' })).id
          const second = (yield* kernel.invoke(threadsCreate, { title: 'Second' })).id
          yield* kernel.invoke(chatBridgeBind, { thread: first })
          yield* chat.nextPost
          yield* kernel.invoke(chatBridgeBind, { thread: second, channel: 'channel-9', guild: 'guild-9' })
          yield* chat.nextPost
          yield* serving(kernel)

          const channel = yield* kernel.invoke(chatBridgePause, { channel: 'channel-9', for: '2 hours' })
          assert.strictEqual(channel.mirrors, 1)
          assert.isNotNull(channel.pause.until)
          const line = yield* chat.nextPost
          assert.strictEqual(line.place, 'place-2', 'only the mirrors in that channel are told')
          assert.include(line.text, 'paused by owner until')

          yield* chat.say(say({ id: 'd-1', place: 'place-2', text: 'in the paused channel' }))
          yield* landed(kernel, second, 'in the paused channel')
          assert.strictEqual((yield* kernel.invoke(runsList, { threadId: second, kind: 'agent.turn' })).length, 0)

          const everything = yield* kernel.invoke(chatBridgePause, { for: '20 ms' })
          assert.strictEqual(everything.mirrors, 2)
          assert.deepStrictEqual(
            [yield* chat.nextPost, yield* chat.nextPost].map(post => post.place),
            ['place-1', 'place-2'],
          )
          const ended = yield* chat.nextPost
          assert.strictEqual(ended.place, 'place-1', 'the mirror its channel still pauses is not told it answers again')
          assert.include(ended.text, 'resumed: the pause for 20 ms ended')
          assert.deepStrictEqual(
            (yield* kernel.invoke(chatBridgeStatus, {})).pauses.map(each => each.scope),
            ['channel'],
            'the channel pause outlives the one for everything',
          )
          yield* chat.say(say({ id: 'd-2', place: 'place-1', text: 'answer me' }))
          assert.include((yield* chat.nextPost).text, 'parser fixed', 'the first channel answers again')

          const both = yield* kernel.invoke(chatBridgePause, { thread: first, channel: 'channel-9' }).pipe(Effect.flip)
          assert.include(both.message, 'one of')
          const unknown = yield* kernel.invoke(chatBridgePause, { thread: 'nope' }).pipe(Effect.flip)
          assert.include(unknown.hint, 'notre chat-bridge bindings')
          const vague = yield* kernel.invoke(chatBridgePause, { for: 'a while' }).pipe(Effect.flip)
          assert.include(vague.hint, '30 minutes')
          const none = yield* kernel.invoke(chatBridgeResume, { thread: first })
          assert.isNull(none.resumed, 'resuming what is not paused changes nothing')
        }),
      ),
    timeout,
  )
})
