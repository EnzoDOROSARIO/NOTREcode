import { assert, describe, it } from '@effect/vitest'
import { agentReads } from '@notrecode/web-plugin/agent-reads'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Stream } from 'effect'
import { Unconfirmed } from '../src/ui/unconfirmed.ts'

const client = KernelClient.of({
  participant: { id: 'local', kind: 'human' },
  invoke: operation => Effect.die(`no ${operation.id} in this test`),
  invokeById: operation => Effect.die(`no ${operation} in this test`),
  stream: operation => Stream.die(`no ${operation.id} in this test`),
  generations: Stream.empty,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

describe('Send again on a message nobody confirmed', () => {
  // The page asks about the message by itself too, and equal reads in flight share one answer: a press can be handed the
  // refusal of a question that was asked before it.
  it.effect('asks for itself when the answer it was handed is a refusal, and gives up when its own is refused too', () =>
    Effect.gen(function* () {
      const before = agentReads.of()
      yield* Effect.addFinalizer(() => Effect.sync(() => agentReads.provide(before)))
      let asked = 0
      const answers = (refusals: number) => {
        asked = 0
        agentReads.provide({
          ...before,
          queue: {
            ...before.queue,
            find: () => Effect.suspend(() => (++asked <= refusals ? Effect.fail('unknown operation') : Effect.succeed({ state: 'missing' }))),
          },
        })
      }
      const press = Effect.suspend(() => Unconfirmed.find(client, { threadId: 't', id: 'send-1' }))

      answers(1)
      assert.deepStrictEqual([(yield* press).state, asked], ['missing', 2])
      answers(2)
      yield* Effect.flip(press)
      assert.strictEqual(asked, 2)
    }).pipe(Effect.scoped),
  )
})
