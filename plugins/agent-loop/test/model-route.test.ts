import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { configSet } from '@maocode/config/contracts'
import { Kernel } from '@maocode/kernel'
import type { ModelRequest } from '@maocode/models/contracts'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

describe('a thread’s model route', () => {
  it.live(
    'a run’s route sets model and effort for that turn; the thread’s stored route applies to later turns, also after a restart',
    () => {
      const requests: Array<ModelRequest> = []
      const answer = (text: string) => (request: ModelRequest) => {
        requests.push(request)
        return { text: [text] }
      }
      const ask = (thread: string, route?: typeof agentRun.input.Type.route) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'say one word' }] })
          const run = yield* kernel.invoke(agentRun, route === undefined ? { threadId: thread, wait: true } : { threadId: thread, route, wait: true })
          assert.deepInclude(run, { started: true, state: 'completed' })
        })
      return Effect.gen(function* () {
        const dirs = yield* scratch
        const boot = { home: dirs.home, workspace: dirs.workspace, config: true, agentLoop: { defaultModel: model } }
        const thread = yield* session(
          { ...boot, turns: [answer('one'), answer('two')] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const created = yield* kernel.invoke(threadsCreate, { title: 'route' })
            yield* kernel.invoke(configSet, { key: 'agent-loop.reasoningEffort', value: 'low', scope: 'thread', thread: created.id })
            yield* ask(created.id, { model, account: null, effort: 'high' })
            yield* kernel.invoke(configSet, {
              key: 'agent-loop.modelRoute',
              value: { model, account: null, effort: 'medium' },
              scope: 'thread',
              thread: created.id,
            })
            yield* ask(created.id)
            return created.id
          }),
        )
        // A new boot on the same home: the thread still runs what was picked for it.
        yield* session({ ...boot, turns: [answer('three')] }, ask(thread))
      }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            assert.deepStrictEqual(
              requests.map(request => [request.model, request.reasoningEffort]),
              [
                [model, 'high'],
                [model, 'medium'],
                [model, 'medium'],
              ],
              'the run’s route wins over the thread’s effort; the stored route wins after that, across a restart',
            )
          }),
        ),
        Effect.scoped,
        Effect.provide(NodeServices.layer),
      )
    },
    // Boots the local runtime profile twice and runs three model calls: about 3 s on an M-series laptop.
    20_000,
  )
})
