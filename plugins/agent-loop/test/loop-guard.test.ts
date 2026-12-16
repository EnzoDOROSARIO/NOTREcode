import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet, runsSignal, runsWatch } from '@notrecode/runs'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Option, Result, Stream } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

const startThread = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'loop' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })

    return thread.id
  })

const textsOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 500 }), page =>
      page.messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : []))),
    ),
  )

const waitForState = (runId: string, states: ReadonlyArray<string>) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.stream(runsWatch, { runId }).pipe(
      Stream.filterMap(entry =>
        entry.event._tag === 'Lifecycle' && states.includes(entry.event.state) ? Result.succeed(entry.event) : Result.fail(undefined),
      ),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    ),
  )

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | import('effect').Scope.Scope>, timeout?: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

describe('loop guard', () => {
  live(
    'three consecutive calls to tools the model was not offered park the run as resumable, with a notice naming the tool and tools_search',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        let modelCalls = 0
        const unknown = () => {
          modelCalls += 1
          return modelCalls <= 3 ? { toolCalls: [{ name: 'not_a_tool', params: {} }] } : { text: ['answered after continue'] }
        }
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { defaultModel: model },
            turns: Array.from({ length: 4 }, () => unknown),
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* startThread('call a missing tool')
            const started = yield* kernel.invoke(agentRun, { threadId, wait: true })
            assert.strictEqual(started.state, 'waiting', JSON.stringify(started))
            const detail = yield* kernel.invoke(runsGet, { runId: started.runId })
            assert.strictEqual(detail.state, 'waiting')
            assert.strictEqual(detail.pendingWait?.reason?.label, 'Unknown tool loop')
            assert.strictEqual(detail.pendingWait?.until, null, 'parked as resumable: nothing wakes it but a person')
            const retryNow = detail.pendingWait?.reason?.retryNow ?? null
            assert.isNotNull(retryNow)
            assert.strictEqual(modelCalls, 3, 'the run parked after three calls, not more')
            const notice = (yield* textsOf(threadId)).find(text => text.includes('not_a_tool'))
            assert.isDefined(notice, 'the notice names the tool')
            assert.include(notice ?? '', 'tools_search', 'and points at tools_search')

            yield* kernel.invoke(runsSignal, { runId: started.runId, event: retryNow ?? '' })
            const done = yield* waitForState(started.runId, ['completed', 'failed', 'cancelled'])
            assert.strictEqual(done.state, 'completed')
            assert.strictEqual(modelCalls, 4, 'continuing resumed on the next step')
            assert.include(yield* textsOf(threadId), 'answered after continue')
          }),
        )
      }),
    30_000,
  )
})
