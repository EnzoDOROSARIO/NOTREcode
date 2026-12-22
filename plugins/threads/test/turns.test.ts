import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { messagesSend, threadsTurns } from '../src/contracts.ts'
import { agentRedactionPlugin, threadsPlugin } from '../src/index.ts'
import { agent, alice, createThread, database, send, text } from './harness.ts'

/**
 * `threads.turns`: every turn of a thread as one light row — the message a person sent, its time, a short label, the start
 * of what answered it and what that answer did — so a rail over a whole thread costs one read instead of every page. The
 * bodies stay on the server: a tool call with a large payload must not ride along, and an agent reads the labels redacted
 * as it reads the messages themselves.
 */

const turns = (kernel: Parameters<typeof createThread>[0], thread: string) => kernel.invoke(threadsTurns, { thread }).pipe(withInvocation(alice))

describe('threads.turns', () => {
  it.live('reads one row per turn of the whole thread, oldest first, without the bodies', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'First: the build\nand its notes')
      yield* kernel
        .invoke(messagesSend, {
          thread: thread.id,
          parts: [
            { _tag: 'Text', text: 'Answer 1: renamed the helper.' },
            { _tag: 'ToolCall', callId: 'c1', tool: 'fs.write', input: { path: '/a', body: 'x'.repeat(4000) } },
            { _tag: 'ToolResult', callId: 'c1', output: { ok: true }, isError: false },
          ],
        })
        .pipe(withInvocation(agent))
      yield* send(kernel, thread.id, 'Second: the tests')
      yield* kernel
        .invoke(messagesSend, {
          thread: thread.id,
          parts: [
            { _tag: 'ToolCall', callId: 'c2', tool: 'shell.run', input: { command: 'pnpm test' } },
            { _tag: 'ToolResult', callId: 'c2', output: { code: 1 }, isError: true },
          ],
        })
        .pipe(withInvocation(agent))

      const answer = yield* turns(kernel, thread.id)
      assert.strictEqual(answer.thread, thread.id)
      assert.deepStrictEqual(
        answer.turns.map(turn => [turn.seq, turn.label, turn.state, turn.failed]),
        [
          [1, 'First: the build and its notes', 'edited', false],
          [3, 'Second: the tests', 'commands', true],
        ],
      )
      // The start of the answer, one line, and nothing else of it: the 4 kB tool payload is not in the answer.
      assert.strictEqual(answer.turns[0]?.preview, 'Answer 1: renamed the helper.')
      assert.strictEqual(answer.turns[1]?.preview, '')
      assert.notInclude(JSON.stringify(answer), 'x'.repeat(100), 'no message body travels with the turns')
      assert.isBelow(JSON.stringify(answer).length, 2000, 'a thread of two turns reads a couple of hundred bytes')
      // A question tool is what a person is asked with, whatever the turn's other tools did.
      yield* kernel
        .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'ToolCall', callId: 'c3', tool: 'questions.ask', input: { question: 'Which?' } }] })
        .pipe(withInvocation(agent))
      const more = yield* turns(kernel, thread.id)
      assert.strictEqual(more.turns.length, 2, 'a question asked inside a turn opens no turn of its own')
      assert.strictEqual(more.turns.at(-1)?.question, true, 'the turn that asked a person something says so')
      // A person's message with no words still names its turn.
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: '   ' }] }).pipe(withInvocation(alice))
      const blank = yield* turns(kernel, thread.id)
      assert.strictEqual(blank.turns.at(-1)?.label, 'User message')
      // A long message is clipped where the rail stops reading it.
      yield* send(kernel, thread.id, 'w'.repeat(400))
      const clipped = yield* turns(kernel, thread.id)
      assert.strictEqual(clipped.turns.at(-1)?.label.length, 120)
      assert.match(clipped.turns.at(-1)?.label ?? '', /…$/u)
    }).pipe(Effect.provide(database)),
  )

  it.live('refuses a thread this caller may not read, and redacts the labels an agent reads', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, agentRedactionPlugin()])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'key sk-live1234567890abcdef')

      const refused = yield* kernel.invoke(threadsTurns, { thread: 'no-such-thread' }).pipe(withInvocation(alice), Effect.flip)
      assert.strictEqual(refused._tag, 'ThreadNotFound')
      assert.include(refused.hint, 'threads list', 'the refusal names how to find the right id')

      const human = yield* turns(kernel, thread.id)
      assert.strictEqual(human.turns[0]?.label, 'key sk-live1234567890abcdef')
      const bot = yield* kernel.invoke(threadsTurns, { thread: thread.id }).pipe(withInvocation(agent))
      assert.strictEqual(bot.turns[0]?.label, 'key [redacted]', 'an agent reads the redacted label, as it reads the message')
    }).pipe(Effect.provide(database)),
  )

  it.live('answers an empty list for a thread nobody wrote in yet', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [text('only the agent spoke')] }).pipe(withInvocation(agent))
      const answer = yield* turns(kernel, thread.id)
      assert.deepStrictEqual(answer.turns, [], 'a thread whose turns a person never opened has no marks')
    }).pipe(Effect.provide(database)),
  )
})
