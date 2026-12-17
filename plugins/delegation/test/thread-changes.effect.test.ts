import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { runsWatch } from '@notrecode/runs/contracts'
import { messagesWatch } from '@notrecode/threads/contracts'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Stream } from 'effect'
import { threadChanges } from '../src/ui/thread-changes.ts'

/**
 * Owner 2026-12-17: the subagent rows read `delegation.turnChildren` every 3 s and `delegation.threadSubagents` every 2 s
 * while a subagent ran. They now read when the thread changes: one of its messages, or a run of it changing state.
 */
const alice = human('alice')

describe('a thread’s subagent changes', () => {
  it.effect('carry each run of the thread changing state, not its progress, and ask the watch for that thread', () =>
    Effect.gen(function* () {
      const asked: Array<string | undefined> = []
      const fixture = definePlugin({
        id: 'thread-changes-fixture',
        version: '1.0.0',
        operations: [runsWatch, messagesWatch],
        setup: Effect.succeed([
          contribute(runsWatch).impl({
            name: 'impl',
            run: input => {
              asked.push(input.threadId)
              return Stream.make(
                { cursor: 1, runId: 'child', at: 1_000, event: { _tag: 'Progress' as const, key: 'call-1', label: 'Bash', phase: 'started' as const } },
                {
                  cursor: 2,
                  runId: 'child',
                  at: 2_000,
                  event: { _tag: 'Lifecycle' as const, state: 'completed' as const, reason: null, pendingApproval: null },
                },
              )
            },
          }),
          contribute(messagesWatch).impl({ name: 'impl', run: () => Stream.empty }),
        ]),
      })
      const kernel = yield* makeKernel([fixture])
      const client = KernelClient.of({
        participant: alice.participant,
        invoke: (operation, input) => kernel.invoke(operation, input).pipe(Effect.provideService(CurrentInvocation, alice)),
        invokeById: (operation, input) => kernel.invokeEncoded(operation, input).pipe(Effect.provideService(CurrentInvocation, alice)),
        stream: (operation, input) => kernel.stream(operation, input).pipe(Stream.provideService(CurrentInvocation, alice)),
        generations: Stream.empty,
        status: Stream.empty,
        nextAttempt: Stream.empty,
        retryNow: Effect.void,
        protocol: Effect.succeed(2),
        backlog: Effect.succeed({ streams: 0, queued: 0 }),
      })
      const changes = yield* threadChanges('t1').pipe(Stream.runCollect, Effect.provideService(KernelClient, client))
      assert.strictEqual(changes.length, 1)
      assert.deepStrictEqual(asked, ['t1'])
    }),
  )
})
