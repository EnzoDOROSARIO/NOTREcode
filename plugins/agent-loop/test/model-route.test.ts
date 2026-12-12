import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { configSet } from '@maocode/config/contracts'
import { Kernel } from '@maocode/kernel'
import type { ModelRequest } from '@maocode/models/contracts'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import { agentContext } from '../src/context-contracts.ts'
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

  it.live(
    'a thread with no route of its own starts on the installation’s route; a thread’s own route still wins',
    () => {
      const requests: Array<ModelRequest> = []
      const answer = (request: ModelRequest) => {
        requests.push(request)
        return { text: ['ok'] }
      }
      return Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, workspace: dirs.workspace, config: true, agentLoop: { defaultModel: model }, turns: [answer, answer] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(configSet, { key: 'agent-loop.modelRoute', value: { model, account: null, effort: 'low' }, scope: 'installation' })
            const fresh = yield* kernel.invoke(threadsCreate, { title: 'new thread' })
            const picked = yield* kernel.invoke(threadsCreate, { title: 'picked thread' })
            yield* kernel.invoke(configSet, {
              key: 'agent-loop.modelRoute',
              value: { model, account: null, effort: 'high' },
              scope: 'thread',
              thread: picked.id,
            })
            for (const thread of [fresh.id, picked.id]) {
              yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'say one word' }] })
              assert.deepInclude(yield* kernel.invoke(agentRun, { threadId: thread, wait: true }), { started: true, state: 'completed' })
            }
          }),
        )
      }).pipe(
        Effect.tap(() =>
          Effect.sync(() =>
            assert.deepStrictEqual(
              requests.map(request => request.reasoningEffort),
              ['low', 'high'],
              'the new thread runs the installation’s route; the picked thread runs its own',
            ),
          ),
        ),
        Effect.scoped,
        Effect.provide(NodeServices.layer),
      )
    },
    // Boots the local runtime profile once and runs two model calls: about 2 s on an M-series laptop.
    20_000,
  )

  it.live(
    'a turn naming only the default agent, which has no model of its own, starts on the installation’s route',
    () => {
      const requests: Array<ModelRequest> = []
      const answer = (request: ModelRequest) => {
        requests.push(request)
        return { text: ['ok'] }
      }
      return Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, workspace: dirs.workspace, config: true, turns: [answer] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(configSet, { key: 'agent-loop.modelRoute', value: { model, account: null, effort: 'low' }, scope: 'installation' })
            const thread = yield* kernel.invoke(threadsCreate, { title: 'first send' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'say one word' }] })
            // What a composer sends before anything was picked: the default agent it listed, no model and no route.
            assert.deepInclude(yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'default', wait: true }), { started: true, state: 'completed' })
          }),
        )
      }).pipe(
        Effect.tap(() =>
          Effect.sync(() =>
            assert.deepStrictEqual(
              requests.map(request => [request.model, request.reasoningEffort]),
              [[model, 'low']],
              'the installation’s route, not AgentModelMissing or a recommended model',
            ),
          ),
        ),
        Effect.scoped,
        Effect.provide(NodeServices.layer),
      )
    },
    // Boots the local runtime profile once and runs one model call: about 2 s on an M-series laptop.
    20_000,
  )

  it.live(
    'agent.context describes a thread on the installation’s or the thread’s route, with no defaultModel set',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          // No usable model of its own, as an installation whose only route is a CLI's: models.recommend names none.
          { home: dirs.home, workspace: dirs.workspace, config: true, turns: [], models: { providers: [], settings: {} } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            // QS 2026-12-12 N2: the TUI read agent.context on every thread and showed `! AgentModelMissing` above turns that answered.
            yield* kernel.invoke(configSet, { key: 'agent-loop.modelRoute', value: { model, account: null, effort: 'low' }, scope: 'installation' })
            const started = yield* kernel.invoke(threadsCreate, { title: 'installation route' })
            const onInstallation = yield* kernel.invoke(agentContext, { threadId: started.id }).pipe(Effect.result)
            assert.isTrue(onInstallation._tag === 'Success', `installation route: ${JSON.stringify(onInstallation)}`)
            yield* kernel.invoke(configSet, {
              key: 'agent-loop.modelRoute',
              value: { model, account: null, effort: 'high' },
              scope: 'thread',
              thread: started.id,
            })
            const onThread = yield* kernel.invoke(agentContext, { threadId: started.id }).pipe(Effect.result)
            assert.isTrue(onThread._tag === 'Success', `thread route: ${JSON.stringify(onThread)}`)
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime profile once, no model call.
    20_000,
  )
})
