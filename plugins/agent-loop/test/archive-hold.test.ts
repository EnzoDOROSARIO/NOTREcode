import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesSend, threadsArchiveHolds, threadsCreate } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

describe('agent loop: archive holds', () => {
  it.live(
    'a thread whose last turn failed is held out of auto-archive until a turn succeeds',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, workspace: dirs.workspace, turns: [() => ({ fail: 'auth' }), () => ({ text: ['fixed'] })] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'flaky' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'go' }] })
            const failed = yield* kernel.invoke(agentRun, { threadId: thread.id, model: 'scripted/default', wait: true })
            assert.strictEqual(failed.state, 'failed')
            const held = (yield* kernel.invoke(threadsArchiveHolds, { thread: thread.id })).holds
            assert.deepStrictEqual(
              held.map(hold => hold.by),
              ['agent-loop'],
            )
            assert.include(held[0]?.reason ?? '', 'failed')

            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'again' }] })
            const ok = yield* kernel.invoke(agentRun, { threadId: thread.id, model: 'scripted/default', wait: true })
            assert.strictEqual(ok.state, 'completed')
            assert.deepStrictEqual((yield* kernel.invoke(threadsArchiveHolds, { thread: thread.id })).holds, [])
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    10_000,
  )
})
