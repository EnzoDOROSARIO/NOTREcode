import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { ScriptedTurn } from '@notrecode/models'
import type { ModelRequest } from '@notrecode/models/contracts'
import { messagesList } from '@notrecode/threads/contracts'
import { Effect, type Scope } from 'effect'
import { backlogCreate, backlogReady, backlogStart, backlogUpdate } from '../src/contracts.ts'
import { scratch, session, scriptedRoute } from './harness.ts'

/**
 * The readiness advice (`backlog.readinessAdvice: 'decide'`): an item the rules already call ready is put to
 * `decide.ask`, through the seam's own default judge (a model turn) answered here by scripted models — no network, no
 * mock. The verdict never blocks an item: it adds an `advisor:` line to the prompt the attempt reads.
 */

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  // Boots the local runtime (SQLite, every built-in) and runs real agent turns.
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)), 30_000)

/** Whether a request is the advisor's (`decide.ask`), told apart from a working turn by the question it carries. */
const asksTheAdvisor = (request: ModelRequest) =>
  request.messages.some(message => message.role === 'user' && message.content.includes('specified enough to start'))

/** Answers the advisory question with `answer` and every other turn with a short report; records every request. */
const scripted =
  (answer: string, requests: Array<ModelRequest>) =>
  (request: ModelRequest): ScriptedTurn => {
    requests.push(request)
    return asksTheAdvisor(request) ? { text: [answer] } : { text: ['Worked on the item.'] }
  }

/** Four turns of the same script: a call the cache was meant to save shows up as a second request, not as an error. */
const script = (answer: string, requests: Array<ModelRequest>) => Array.from({ length: 4 }, () => scripted(answer, requests))

const advisorSaw = (requests: ReadonlyArray<ModelRequest>) => requests.filter(asksTheAdvisor)

const underspecified = '{"verdict":"fail","reason":"no acceptance criteria"}'

/** The prompt an attempt started from: the thread's first message. */
const promptOf = (threadId: string) =>
  Effect.map(
    Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesList, { thread: threadId, limit: 1 })),
    page => page.messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : []))).join('\n'),
  )

describe('backlog readiness advice', () => {
  live('a ready item the advisor reads as underspecified stays startable, and the attempt reads the reason', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const requests: Array<ModelRequest> = []
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, backlog: { readinessAdvice: 'decide' }, turns: script(underspecified, requests) },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Wire the export', status: 'todo' })

          const [inspected] = yield* kernel.invoke(backlogReady, { id: `b:${item.id}` })
          assert.isTrue(inspected?.ready, 'the advisor never makes an item unstartable')
          assert.deepStrictEqual(inspected?.reasons, [])
          assert.lengthOf(advisorSaw(requests), 1, 'the ready item is put to the judge once')

          yield* kernel.invoke(backlogReady, { id: `b:${item.id}` })
          assert.lengthOf(advisorSaw(requests), 1, 'a second read of the same revision answers from the cache')

          const started = yield* kernel.invoke(backlogStart, { route: scriptedRoute, id: `b:${item.id}` })
          assert.lengthOf(advisorSaw(requests), 1, 'the start reuses the verdict the inspection already paid for')
          assert.include(yield* promptOf(started.threadId), 'advisor: no acceptance criteria', 'the attempt reads the reason')
          assert.notStrictEqual(started.item.status, 'todo', 'the item starts: the advice never withholds a start')
        }),
      )
    }),
  )

  live('an item the rules do not call ready is never put to the judge', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const requests: Array<ModelRequest> = []
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, backlog: { readinessAdvice: 'decide' }, turns: script(underspecified, requests) },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const blocker = yield* kernel.invoke(backlogCreate, { title: 'Publish the schema', status: 'todo' })
          const blocked = yield* kernel.invoke(backlogCreate, { title: 'Wire the export', status: 'todo' })
          yield* kernel.invoke(backlogUpdate, { id: `b:${blocked.id}`, addLinks: [{ type: 'item', target: blocker.id, relation: 'depends-on' }] })

          const [inspected] = yield* kernel.invoke(backlogReady, { id: `b:${blocked.id}` })
          assert.isFalse(inspected?.ready, 'a blocker still decides readiness')
          assert.lengthOf(advisorSaw(requests), 0, 'a blocked item costs no tokens: the rules already said why')

          const refused = yield* Effect.result(kernel.invoke(backlogStart, { route: scriptedRoute, id: `b:${blocked.id}` }))
          assert.strictEqual(refused._tag, 'Failure', 'the start is still refused')
          assert.lengthOf(advisorSaw(requests), 0, 'and it asks nothing either')
        }),
      )
    }),
  )

  live('with the advice off (the default) nothing is asked and the prompt carries no advisor line', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const requests: Array<ModelRequest> = []
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: script(underspecified, requests) },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Wire the export', status: 'todo' })

          const [inspected] = yield* kernel.invoke(backlogReady, { id: `b:${item.id}` })
          assert.isTrue(inspected?.ready)
          const started = yield* kernel.invoke(backlogStart, { route: scriptedRoute, id: `b:${item.id}` })
          assert.lengthOf(advisorSaw(requests), 0, 'off spends no tokens: decide.ask is never called')
          assert.notInclude(yield* promptOf(started.threadId), 'advisor:')
        }),
      )
    }),
  )

  live('an item the advisor reads as specified enough adds no line', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const requests: Array<ModelRequest> = []
      const specified = '{"verdict":"pass","reason":"the title names the outcome and the test that proves it"}'
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, backlog: { readinessAdvice: 'decide' }, turns: script(specified, requests) },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Wire the export, proven by export.test.ts', status: 'todo' })
          yield* kernel.invoke(backlogReady, { id: `b:${item.id}` })

          const started = yield* kernel.invoke(backlogStart, { route: scriptedRoute, id: `b:${item.id}` })
          assert.lengthOf(advisorSaw(requests), 1, 'the judge was asked')
          assert.notInclude(yield* promptOf(started.threadId), 'advisor:')
        }),
      )
    }),
  )
})
