import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { configSet } from '@notrecode/config/contracts'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { ModelRequest } from '@notrecode/models/contracts'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

describe('a thread’s reasoning effort', () => {
  it.live(
    'reaches the model request from the thread, else from the installation; a thread that sets none sends no effort',
    () => {
      const requests: Array<ModelRequest> = []
      return Effect.gen(function* () {
        const dirs = yield* scratch
        const answer = (text: string) => (request: ModelRequest) => {
          requests.push(request)
          return { text: [text] }
        }
        const asked = (title: string) =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'say one word' }] })
            const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })

            assert.deepInclude(run, { started: true, state: 'completed' })
            return thread.id
          })
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            config: true,
            agentLoop: { defaultModel: model },
            turns: [answer('one'), answer('two'), answer('three')],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* asked('unset')
            yield* kernel.invoke(configSet, { key: 'agent-loop.reasoningEffort', value: 'low' })
            yield* asked('installation')
            const thread = yield* asked('thread')
            yield* kernel.invoke(configSet, { key: 'agent-loop.reasoningEffort', value: 'high', scope: 'thread', thread })
            yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'say one more word' }] })
            const run = yield* kernel.invoke(agentRun, { threadId: thread, wait: true })
            assert.deepInclude(run, { started: true, state: 'completed' })
          }),
        )
      }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            assert.lengthOf(requests, 4)
            assert.isFalse(Object.hasOwn(requests[0] ?? {}, 'reasoningEffort'), 'no effort anywhere: the request holds no key')
            assert.strictEqual(requests[1]?.reasoningEffort, 'low', 'the installation value applies to a thread that sets none')
            assert.strictEqual(requests[2]?.reasoningEffort, 'low', 'and to a thread about to override it')
            assert.strictEqual(requests[3]?.reasoningEffort, 'high', 'the thread’s own value wins over the installation’s')
          }),
        ),
        Effect.scoped,
        Effect.provide(NodeServices.layer),
      )
    },
    // Boots the local runtime profile (SQLite files, every built-in) and runs four model calls: about 2 s on an M-series laptop.
    15_000,
  )

  it.live(
    'a run’s own effort wins for that turn only',
    () => {
      const requests: Array<ModelRequest> = []
      const answer = (text: string) => (request: ModelRequest) => {
        requests.push(request)
        return { text: [text] }
      }
      const asked = (threadId: string) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'say one word' }] })
          return yield* kernel.invoke(agentRun, { threadId, wait: true })
        })
      return Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, workspace: dirs.workspace, config: true, agentLoop: { defaultModel: model }, turns: [answer('one'), answer('two')] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'per-run effort' })
            yield* kernel.invoke(configSet, { key: 'agent-loop.reasoningEffort', value: 'low', scope: 'thread', thread: thread.id })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'say one word' }] })
            const named = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true, reasoningEffort: 'high' })
            assert.deepInclude(named, { started: true, state: 'completed' })
            const plain = yield* asked(thread.id)
            assert.deepInclude(plain, { started: true, state: 'completed' })
          }),
        )
      }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            assert.lengthOf(requests, 2)
            assert.strictEqual(requests[0]?.reasoningEffort, 'high', 'the effort the run named wins over the thread’s')
            assert.strictEqual(requests[1]?.reasoningEffort, 'low', 'the next run reads the thread setting again')
          }),
        ),
        Effect.scoped,
        Effect.provide(NodeServices.layer),
      )
    },
    // Boots the local runtime profile and runs two model calls: about 2 s on an M-series laptop.
    15_000,
  )
})
