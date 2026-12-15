import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { messagesList, messagesSend, messagesWatch } from '../src/contracts.ts'
import { agentRedactionPlugin, threadsPlugin } from '../src/index.ts'
import { agent, alice, createThread, database, send, texts, watchMessages } from './harness.ts'

const secret = 'sk-live1234567890abcdef'

describe('agent redaction (optional plugin)', () => {
  it.live('agents see a redacted snapshot, deltas and pages; humans and storage keep the original', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, agentRedactionPlugin()])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, `key ${secret}`)

      const human = yield* watchMessages(kernel, { thread: thread.id }, alice)
      const bot = yield* watchMessages(kernel, { thread: thread.id }, agent)
      assert.deepStrictEqual(texts(human.first), [`key ${secret}`])
      assert.deepStrictEqual(texts(bot.first), ['key [redacted]'])

      yield* kernel
        .invoke(messagesSend, {
          thread: thread.id,
          parts: [
            { _tag: 'Text', text: `again ${secret}` },
            { _tag: 'ToolResult', callId: 'c1', output: { env: [secret] }, isError: false },
          ],
        })
        .pipe(withInvocation(alice))
      const humanDelta = yield* human.next
      const botDelta = yield* bot.next
      assert.deepStrictEqual(texts(humanDelta), [`again ${secret}`])
      assert.deepStrictEqual(texts(botDelta), ['again [redacted]'])
      assert.deepStrictEqual(botDelta._tag === 'Delta' ? botDelta.message.parts[1] : undefined, {
        _tag: 'ToolResult',
        callId: 'c1',
        output: { env: ['[redacted]'] },
        isError: false,
      })

      const page = (as: typeof alice) => kernel.invoke(messagesList, { thread: thread.id }).pipe(withInvocation(as))
      assert.include(JSON.stringify(yield* page(alice)), secret)
      assert.notInclude(JSON.stringify(yield* page(agent)), secret)
    }).pipe(Effect.provide(database)),
  )

  it.live('explain shows the projection applied for an agent and skipped for a human', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, agentRedactionPlugin()])
      const forAgent = yield* kernel.explain(messagesWatch, agent)
      const forHuman = yield* kernel.explain(messagesWatch, alice)
      assert.include(
        forAgent.steps.map(step => step.contribution),
        'threads-agent-redaction/agents-see-redacted',
      )
      assert.deepInclude(forHuman.skipped, { contribution: 'threads-agent-redaction/agents-see-redacted', why: 'participant kind human' })
    }).pipe(Effect.provide(database)),
  )
})
