import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { awaitApproval, runKind, runsPlugin } from '@notrecode/runs'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Schema } from 'effect'
import { inboxPlugin } from '../src/index.ts'
import { alice, aliceRef, createThread, database, startRun, takeUntil, upsertedByKind, watchInbox } from './harness.ts'

const asks = definePlugin({
  id: 'fixture-asks',
  version: '1.0.0',
  setup: Effect.succeed([
    ...runKind({
      kind: 'fixture.asks',
      description: 'Asks for approval.',
      input: Schema.Struct({}),
      output: Schema.Struct({}),
      run: () => Effect.as(awaitApproval('ship it'), {}),
    }),
  ]),
})

const lead: Invocation['participant'] = { id: 'agent:lead', kind: 'agent', onBehalfOf: alice.participant }
const sub: Invocation['participant'] = { id: 'agent:sub', kind: 'agent', onBehalfOf: lead }

/** A subagent that asks waits for ever unless the person its lead works for hears of it. */
describe('a subagent that asks for approval', () => {
  for (const { level, participant } of [
    { level: 'started by an agent', participant: lead },
    { level: 'started by a subagent', participant: sub },
  ])
    it.live(`${level} asks the person at the end of the chain, and names the thread it was started from`, () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernelWithBus([threadsPlugin, runsPlugin({}), inboxPlugin, asks])
        const parent = yield* createThread(kernel, { title: 'Fix login' })
        const inbox = yield* watchInbox(kernel)
        const as: Invocation = { participant, scope: { thread: parent.id }, correlationId: 'corr-sub' }
        const child = yield* kernel.invoke(threadsCreate, { title: 'Look at the tests' }).pipe(withInvocation(as))
        const run = yield* startRun(kernel, { kind: 'fixture.asks', input: {}, threadId: child.id }, { ...as, scope: { thread: child.id } })
        assert.strictEqual(run.state, 'waitingApproval')
        const event = yield* takeUntil(inbox.next, upsertedByKind('needsApproval'))
        const item = event._tag === 'Upserted' ? event.item : undefined
        assert.deepStrictEqual([item?.thread, item?.participant], [child.id, aliceRef])
        assert.include(item?.body, 'ship it')
        assert.include(item?.body, 'Fix login')
      }).pipe(Effect.scoped, Effect.provide(database)),
    )
})
