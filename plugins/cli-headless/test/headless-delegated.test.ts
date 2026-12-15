import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin, agentRun } from '@notrecode/agent-loop'
import { delegationPlugin } from '@notrecode/delegation'
import { delegationSettled } from '@notrecode/delegation/contracts'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@notrecode/models'
import type { ModelRequest } from '@notrecode/models/contracts'
import { runsList } from '@notrecode/runs'
import { builtin, local } from '@notrecode/runtime'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { triggersPlugin, triggersRun } from '@notrecode/triggers'
import { ConfigProvider, Effect, FileSystem, Layer, Schema, type Scope, Stream } from 'effect'

const NoConfig = Schema.Struct({})

const contentOf = (request: ModelRequest) =>
  request.messages.map(message => (message.role === 'user' ? message.content : JSON.stringify(message.content))).join('\n')

/** One stateless script for every agent: the coordinator delegates two tasks and ends its turn; the children answer. */
const router = (request: ModelRequest) => {
  const text = contentOf(request)
  if (request.system?.includes('WORKER') === true) {
    if (text.includes('count apples')) return { text: ['apples: 3'] }
    if (text.includes('count pears')) return { text: ['pears: 5'] }
    return { text: ['nothing to do'] }
  }
  if (text.includes('Subagent results')) {
    const found = [...text.matchAll(/(apples|pears): \d/g)].map(match => match[0])
    return { text: [`Summary: ${[...new Set(found)].toSorted().join(', ')}`] }
  }
  if (request.messages.at(-1)?.role === 'tool') return { text: ['Delegated to two subagents; ending my turn until they report.'] }
  return {
    toolCalls: [
      {
        name: 'agent_delegate',
        params: {
          tasks: [
            { task: 'Task: count apples', agent: 'worker', title: 'apples' },
            { task: 'Task: count pears', agent: 'worker', title: 'pears' },
          ],
        },
      },
    ],
  }
}

const turns: ReadonlyArray<ScriptedStep> = Array.from({ length: 40 }, () => router)

const session = <A, E>(home: string, use: Effect.Effect<A, E, Kernel | Scope.Scope>) => {
  const extra = [
    builtin({
      id: 'models',
      description: 'Scripted models.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [modelsPlugin(), scriptedModels({ turns })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [
        agentLoopPlugin({
          defaultModel: 'scripted/default',
          agents: [
            {
              id: 'coordinator',
              model: 'scripted/default',
              systemPrompt: 'COORDINATOR: split the work, delegate, summarize.',
              tools: ['agent.delegate', 'agent.children'],
            },
            { id: 'worker', model: 'scripted/default', systemPrompt: 'WORKER: do the task and answer briefly.', tools: [] },
          ],
        }),
      ],
    }),
  ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: distribution => [...distribution.filter(entry => entry.id !== 'triggers' && entry.id !== 'delegation'), ...extra],
    plugins: [triggersPlugin({ reconcileInterval: '50 millis', restartDelay: '50 millis' }), delegationPlugin()],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
  return use.pipe(Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

const alice = human('alice', { correlationId: 'test' })

describe('headless delegation', () => {
  it.live(
    'delegation.settled names the subagents, then the turn their report wakes, and ends once the tree is quiet',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-cli-headless-delegated-' })
        yield* session(
          home,
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* Effect.forkScoped(Stream.runDrain(kernel.stream(triggersRun, {})))

            const quiet = yield* kernel.invoke(threadsCreate, { title: 'nothing delegated' })
            assert.deepStrictEqual(
              yield* Stream.runCollect(kernel.stream(delegationSettled, { threadId: quiet.id, after: 'none' })),
              [],
              'a thread with no subagents ends at once',
            )

            const thread = yield* kernel.invoke(threadsCreate, { title: 'fruit inventory' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Count the apples and the pears, in parallel.' }] })
            const first = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'coordinator', wait: true })
            const steps = yield* Stream.runCollect(kernel.stream(delegationSettled, { threadId: thread.id, after: first.runId }))
            const wake = (yield* kernel.invoke(runsList, { kind: 'agent.turn', threadId: thread.id })).find(run => run.runId !== first.runId)
            assert.deepStrictEqual(steps, [
              { _tag: 'Delegated', children: 2 },
              { _tag: 'Woken', runId: wake?.runId ?? 'no wake turn' },
            ])
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime (SQLite, every built-in) and runs four scripted agent turns.
    15_000,
  )
})
