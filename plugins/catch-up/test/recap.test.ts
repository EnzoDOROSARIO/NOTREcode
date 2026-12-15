import { assert, describe, it } from '@effect/vitest'
import { catchUpPlugin } from '@notrecode/catch-up'
import { catchUpRecap } from '@notrecode/catch-up/contracts'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { temporaryDatabase } from '@notrecode/kernel-test/database'
import { human } from '@notrecode/kernel-test/invocation'
import { threadsPlugin } from '@notrecode/threads'
import { type MessagePart, messagesSend, threadsArchive, threadsCreate, threadsFork, threadsPurge } from '@notrecode/threads/contracts'
import { threadsSee } from '@notrecode/threads/seen'
import { Effect } from 'effect'

/**
 * `catchUp.recap` against the real threads plugin: a reader away for a long time still gets the newest turn's answer,
 * an archived thread still answers, a purged one says how to find the thread again, and a fork starts with no place.
 */

const database = temporaryDatabase('catch-up.db')
const alice = human('alice')
const agent: Invocation = {
  participant: { id: 'claude', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } },
  scope: {},
  correlationId: 'corr-run',
}
const asAlice = withInvocation(alice)

const step = (runId: string): MessagePart => ({ _tag: 'Extension', kind: 'agent.step', data: { runId, step: 1 } })

const setup = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([threadsPlugin, catchUpPlugin()])
  const thread = yield* kernel.invoke(threadsCreate, { title: 'Away' }).pipe(asAlice)
  const post = (parts: ReadonlyArray<MessagePart>, as: Invocation = agent) => kernel.invoke(messagesSend, { thread: thread.id, parts }).pipe(withInvocation(as))
  const first = yield* post([{ _tag: 'Text', text: 'Start' }], alice)
  yield* kernel.invoke(threadsSee, { thread: thread.id, seq: first.seq }).pipe(asAlice)

  const recap = kernel.invoke(catchUpRecap, { threadId: thread.id }).pipe(asAlice)
  return { kernel, thread, post, recap, place: first.seq }
})

describe('catchUp.recap', () => {
  it.effect('a reader away for 520 messages gets every turn counted and the newest answer, not the 500th', () =>
    Effect.gen(function* () {
      const { post, recap } = yield* setup
      for (let turn = 1; turn <= 260; turn += 1) {
        yield* post([step(`r${String(turn)}`), { _tag: 'ToolCall', callId: `c${String(turn)}`, tool: 'fs.read', input: {} }])
        yield* post([step(`r${String(turn)}`), { _tag: 'Text', text: `Answer ${String(turn)}` }])
      }
      const answer = yield* recap
      assert.strictEqual(answer.messages, 520)
      assert.strictEqual(answer.turns, 260)
      assert.strictEqual(answer.toolCalls, 260)
      assert.strictEqual(answer.lastAnswer, 'Answer 260')
    }).pipe(Effect.provide(database)),
  )

  it.effect('an archived thread still answers with what happened', () =>
    Effect.gen(function* () {
      const { kernel, thread, post, recap } = yield* setup
      yield* post([step('r1'), { _tag: 'Text', text: 'Done while you were away.' }])
      yield* kernel.invoke(threadsArchive, { thread: thread.id }).pipe(asAlice)
      const answer = yield* recap
      assert.strictEqual(answer.turns, 1)
      assert.strictEqual(answer.lastAnswer, 'Done while you were away.')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a purged thread fails with a way to find the thread again, so the row stays away', () =>
    Effect.gen(function* () {
      const { kernel, thread, post, recap } = yield* setup
      yield* post([step('r1'), { _tag: 'Text', text: 'Gone soon.' }])
      yield* kernel.invoke(threadsArchive, { thread: thread.id }).pipe(asAlice)
      yield* kernel.invoke(threadsPurge, { threads: [thread.id], confirm: true }).pipe(asAlice)
      const failed = yield* recap.pipe(Effect.flip)
      assert.strictEqual(failed._tag, 'CatchUpUnavailable')
      assert.include(failed.hint, 'notre threads list')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a fork made after the reader left starts with no place, and the thread it came from keeps its recap', () =>
    Effect.gen(function* () {
      const { kernel, thread, post, recap } = yield* setup
      yield* post([step('r1'), { _tag: 'Text', text: 'Before the fork.' }])
      const fork = yield* kernel.invoke(threadsFork, { threadId: thread.id }).pipe(asAlice)
      const onFork = yield* kernel.invoke(catchUpRecap, { threadId: fork.id }).pipe(asAlice)
      assert.strictEqual(onFork.after, 0, 'no place in the fork: the timeline draws no line and the row stays away')
      assert.strictEqual((yield* recap).lastAnswer, 'Before the fork.')
    }).pipe(Effect.provide(database)),
  )
})
