import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/kernel-test/database'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { threadsPlugin } from '@notrecode/threads'
import { type Message, type MessagePart, messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { postOnce } from '../src/engine.ts'

const database = temporaryDatabase('post-once.db')
const alice = human('alice')
const claude = agent('claude')
const text = (value: string): MessagePart => ({ _tag: 'Text', text: value })

const bodies = (messages: ReadonlyArray<Message>) => messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))

describe('postOnce', () => {
  it.effect('finds the message it already posted behind 60 newer ones', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Long turn' }).pipe(withInvocation(alice))
      const step = postOnce({ threadId: thread.id, parts: [text('step')], key: 'run-1:step-1', as: claude }).pipe(Effect.provideService(Kernel, kernel))
      const first = yield* step
      yield* Effect.forEach(
        Array.from({ length: 60 }, (_, index) => `filler ${index}`),
        value => kernel.invoke(messagesSend, { thread: thread.id, parts: [text(value)] }).pipe(withInvocation(alice)),
      )

      const again = yield* step
      assert.strictEqual(again.id, first.id, 'the re-run returns the message it already posted')
      const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 500 })
      assert.lengthOf(page.messages, 61, 'and posts nothing a second time')
      assert.deepStrictEqual(
        bodies(page.messages).filter(body => body === 'step'),
        ['step'],
      )
    }).pipe(Effect.provide(database)),
  )
})
