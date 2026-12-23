import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type CacheMisses, usageRecord } from '@notrecode/runtime-contracts/usage'
import { messagesSend } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { firstBootInSetup, live, scratch, session, spawns, threadWith } from './harness.ts'

firstBootInSetup()

/** The causes every usage row names, in order: the real plugin records them, this only watches. */
const recorded = (rows: Array<CacheMisses | undefined>) =>
  definePlugin({
    id: 'test-usage-records',
    version: '1.0.0',
    operations: [usageRecord],
    setup: Effect.succeed([
      contribute(usageRecord).observe({
        name: 'usage-records',
        tap: event => Effect.sync(() => (event._tag === 'Started' ? rows.push(event.input.cacheMisses) : undefined)),
      }),
    ]),
  })

const turn = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const done = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
    assert.strictEqual(done.state, 'completed')
  })

const say = (thread: string, text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] })
    yield* turn(thread)
  })

const none: CacheMisses = { newText: 0, compaction: 0, expired: 0, rewritten: 0, firstCall: 0, switched: 0, unclassified: 0 }

describe('the cause of a cache miss', () => {
  live(
    'is recorded with the usage row, and a session resumed by another server is compared with its own last request',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const rows: Array<CacheMisses | undefined> = []
        const options = { ...dirs, mode: 'claude', plugins: [recorded(rows)] } as const
        const threadId = yield* session(options, Effect.tap(threadWith('cache-call:2/0/10000'), turn))
        assert.deepStrictEqual(rows, [{ ...none, firstCall: 10_002 }])
        yield* session(
          options,
          Effect.gen(function* () {
            yield* say(threadId, 'cache-call:3/9990/507')
            yield* say(threadId, 'cache-call:2/0/11000')
          }),
        )
        assert.deepStrictEqual(rows.slice(1), [
          { ...none, newText: 510 },
          { ...none, newText: 502, rewritten: 10_500 },
        ])
      }),
    spawns(3),
  )
})
