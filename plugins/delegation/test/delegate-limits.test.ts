import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin } from '@notrecode/agent-loop'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { agent } from '@notrecode/kernel-test/invocation'
import { modelsPlugin, scriptedModels, type ScriptedStep, type ScriptedTurn } from '@notrecode/models'
import type { ModelRequest } from '@notrecode/models/contracts'
import { runsWatch } from '@notrecode/runs'
import { builtin, local, type RuntimeServices } from '@notrecode/runtime'
import { threadsCreate } from '@notrecode/threads/contracts'
import { triggersPlugin } from '@notrecode/triggers'
import { approvalsPlugin, ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { ConfigProvider, Deferred, Effect, FileSystem, Layer, Path, Schema, type Scope, Stream } from 'effect'
import { agentChildren, agentDelegate } from '../src/contracts.ts'
import { delegationPlugin } from '../src/index.ts'

/**
 * What `delegation.maxChildren` counts: children that work or wait for a slot, never children whose result nobody read
 * yet. A coordinator can only collect results once its own turn ends, so counting the unread ones made it wait for
 * something only that end could cause — 26 children held a place while about 5 had a running turn, and a start of 6 more
 * was refused under a slot cap of 20. `delegation.maxUncollected` bounds that pile instead, in its own refusal.
 */

const NoConfig = Schema.Struct({})
const caseLimit = 30_000

const withSetupServices = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

/** Holds the calling tool until the test releases it, so the child's turn is running and not parked. */
const hold = defineOperation({ id: 'fixture.hold', kind: 'query', input: Schema.Struct({}), output: Schema.Struct({ released: Schema.Boolean }) })

const holdPlugin = (released: Deferred.Deferred<void>) =>
  definePlugin({
    id: 'fixture-hold',
    version: '1.0.0',
    operations: [hold],
    setup: Effect.succeed([contribute(hold).impl({ name: 'hold', run: () => Effect.as(Deferred.await(released), { released: true }) })]),
  })

/** QUICK answers at once, HELD holds its tool open, CAREFUL asks a person before it writes anything. */
const router = (request: ModelRequest): ScriptedTurn => {
  if (request.system?.includes('HELD') === true) return { toolCalls: [{ name: 'fixture_hold', params: {} }] }
  if (request.system?.includes('CAREFUL') === true) return { toolCalls: [{ name: 'fs_write', params: { path: 'parked.txt', content: 'x' } }] }
  return { text: ['done'] }
}

const turns: ReadonlyArray<ScriptedStep> = Array.from({ length: 40 }, () => router)

interface SessionOptions {
  readonly home: string
  readonly workspace: string
  readonly delegation: Parameters<typeof delegationPlugin>[0]
  readonly fixtures?: ReadonlyArray<Plugin<never>>
}

const session = <A, E>(options: SessionOptions, use: Effect.Effect<A, E, Kernel | Scope.Scope>) => {
  const tools = withSetupServices(toolsCorePlugin(), Layer.mergeAll(NodeServices.layer, Workspace.layer(options.workspace), ShellJobs.layer))
  const extra = [
    builtin({
      id: 'models',
      description: 'Scripted models.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [modelsPlugin(), scriptedModels({ turns })],
    }),
    builtin({
      id: 'tools',
      description: 'File tools, so a child can park on an approval.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [tools, approvalsPlugin({ defaultMode: 'ask' })],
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
            { id: 'quick', model: 'scripted/default', systemPrompt: 'QUICK: answer at once.', tools: [] },
            { id: 'held', model: 'scripted/default', systemPrompt: 'HELD: call the tool and wait.', tools: ['fixture.hold'] },
            { id: 'careful', model: 'scripted/default', systemPrompt: 'CAREFUL: write the file.', tools: ['fs.write'] },
          ],
        }),
      ],
    }),
  ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: distribution => [...distribution.filter(entry => ['threads', 'runs', 'usage', 'catch-up'].includes(entry.id)), ...extra],
    plugins: [triggersPlugin({ reconcileInterval: '50 millis', restartDelay: '50 millis' }), delegationPlugin(options.delegation), ...(options.fixtures ?? [])],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))
  return use.pipe(Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

/** The home and workspace of one test run. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-delegate-limits-' })
  const home = path.join(root, 'home')
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(workspace, { recursive: true })

  return { home, workspace }
})

/** Completes once the run's journal records `state`. */
const untilState = (kernel: KernelShape, runId: string, state: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === state),
    Stream.runHead,
    Effect.timeoutOption('10 seconds'),
  )

/**
 * One `agent.delegate` call from a coordinator, one task per agent named: an agent calling from its own thread. The task
 * text carries the correlation id, because two calls with the same tasks are one call to the kernel: `agent.delegate` is
 * idempotent on a fingerprint of its input, so an identical second call returns the first one's children instead of
 * starting any.
 */
const started = (kernel: KernelShape, threadId: string, agents: readonly [string, ...ReadonlyArray<string>], correlationId: string) => {
  const [first, ...rest] = agents
  const taskOf = (at: number, agent: string) => ({ task: `${correlationId} task ${at}`, agent, title: `${correlationId} ${at}` })

  return kernel
    .invoke(agentDelegate, { threadId, tasks: [taskOf(1, first), ...rest.map((agent, index) => taskOf(index + 2, agent))] })
    .pipe(withInvocation(agent('coordinator', { scope: { thread: threadId }, correlationId })))
}

const live = (name: string, test: () => Effect.Effect<void, unknown, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), caseLimit)

describe('what delegation.maxChildren counts', () => {
  live('a child that ended with its result still unread holds no place', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, delegation: { maxChildren: 2 } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'unread results' })
          const first = yield* started(kernel, thread.id, ['quick', 'quick'], 'two-quick')
          assert.lengthOf(first.children, 2)
          for (const child of first.children) yield* untilState(kernel, child.runId, 'completed')
          // Nobody collected them: `delegation.report` is what the coordinator's next ended turn calls.
          const more = yield* started(kernel, thread.id, ['quick'], 'one-more')
          assert.lengthOf(more.children, 1, 'two settled results nobody read leave maxChildren 2 free for a third child')
          assert.lengthOf(yield* kernel.invoke(agentChildren, { threadId: thread.id }), 3)
        }),
      )
    }),
  )

  live('a child that waits for a person holds no place', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, delegation: { maxChildren: 1 } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'parked child' })
          const parked = yield* started(kernel, thread.id, ['careful'], 'parked')
          assert.lengthOf(parked.children, 1)
          const child = parked.children[0]
          assert.isDefined(child)
          yield* untilState(kernel, child.runId, 'waitingApproval')
          const more = yield* started(kernel, thread.id, ['quick'], 'beside-a-parked-child')
          assert.lengthOf(more.children, 1, 'a child parked on a person leaves maxChildren 1 free')
        }),
      )
    }),
  )

  live('a child that works holds a place, and the refusal names the limit with both numbers', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const released = yield* Deferred.make<void>()
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, delegation: { maxChildren: 1 }, fixtures: [holdPlugin(released)] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'a working child' })
          const running = yield* started(kernel, thread.id, ['held'], 'held')
          const child = running.children[0]
          assert.isDefined(child)
          yield* untilState(kernel, child.runId, 'running')
          const refused = yield* Effect.flip(started(kernel, thread.id, ['quick'], 'over-the-limit'))
          assert.strictEqual(refused._tag, 'DelegationRefused')
          if (refused._tag === 'DelegationRefused')
            assert.include(refused.message, 'subagent working or queued (of 1 allowed) and 1 more would exceed maxChildren')
        }),
      )
    }),
  )

  live('uncollected results have their own bound, and its refusal names it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, delegation: { maxChildren: 8, maxUncollected: 2 } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'unread pile' })
          const first = yield* started(kernel, thread.id, ['quick', 'quick'], 'two-unread')
          for (const child of first.children) yield* untilState(kernel, child.runId, 'completed')
          const refused = yield* Effect.flip(started(kernel, thread.id, ['quick'], 'past-the-pile'))
          assert.strictEqual(refused._tag, 'DelegationRefused')
          if (refused._tag === 'DelegationRefused')
            assert.include(refused.message, 'subagent results uncollected (of 2 allowed) and 1 more would exceed maxUncollected')
        }),
      )
    }),
  )

  live('two delegations at once never both pass the limit', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const released = yield* Deferred.make<void>()
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, delegation: { maxChildren: 1 }, fixtures: [holdPlugin(released)] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'two at once' })
          const both = yield* Effect.all(
            [started(kernel, thread.id, ['held'], 'race-a'), started(kernel, thread.id, ['held'], 'race-b')].map(effect => Effect.result(effect)),
            { concurrency: 'unbounded' },
          )
          assert.strictEqual(both.filter(outcome => outcome._tag === 'Success').length, 1, 'one delegation started its child')
          assert.strictEqual(both.filter(outcome => outcome._tag === 'Failure').length, 1, 'the other one was refused')
          assert.lengthOf(yield* kernel.invoke(agentChildren, { threadId: thread.id }), 1, 'the second lost, it did not start beside the first')
        }),
      )
    }),
  )
})
