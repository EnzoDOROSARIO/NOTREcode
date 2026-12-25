import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation, type Invocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { distributionBuiltins, local } from '@notrecode/runtime'
import { ConfigProvider, Effect, Exit, FileSystem, Layer, Path, type Schema } from 'effect'
import { capabilities, cliBuiltins } from '../src/profile.ts'

const builtinPlugins = await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer)))
/** Its folder does not exist, so a command nobody is asked for starts nothing that outlives the scene. */
const command = { toolCalls: [{ name: 'processes_start', params: { name: 'probe', command: 'true', cwd: '/absent/folder' } }] }
const builtins = cliBuiltins({ enabled: new Set(capabilities), scripted: { turns: [command, { text: ['done'] }], model: undefined }, autoWorkspace: false })(
  builtinPlugins,
)

const person = (scope: Invocation['scope']): Invocation => ({ participant: { id: 'local', kind: 'human' }, scope, correlationId: 'turn-project' })
const agent = (scope: Invocation['scope']): Invocation => ({
  participant: { id: 'agent:default', kind: 'agent', onBehalfOf: { id: 'local', kind: 'human' } },
  scope,
  correlationId: 'turn-project',
})

type Mode = 'ask' | 'full-access'
interface Scene {
  /** The mode of the project the call comes from. */
  readonly sender: Mode
  /** The mode of the project of the thread the turn runs on. */
  readonly thread: Mode
  /** The sender's own project may make no more calls. */
  readonly spent?: true
}

/** An agent of one project starts a turn on a thread of another one, on the CLI's own plugin set: how the start and its run end. */
const turn = (scene: Scene) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = (prefix: string) => Effect.flatMap(fs.makeTempDirectoryScoped({ prefix }), fs.realPath)
    const home = yield* folder('turn-project-home-')
    const sender = yield* folder('turn-project-sender-')
    const reader = yield* folder('turn-project-reader-')
    const budgets = [{ id: 'sender', scope: 'project', subject: sender, metric: 'calls', window: 'day', limit: 0 }]
    const config = {
      approvals: { mode: 'full-access' },
      ...(scene.spent === true ? { plugins: { builtin: { budgets: { enabled: true, config: { budgets } } } } } : {}),
    }
    yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify(config))

    return yield* Effect.gen(function* () {
      const kernel = yield* Kernel
      const call = (op: string, input: Schema.Json, as: Invocation) => Effect.map(kernel.invokeEncoded(op, input).pipe(withInvocation(as)), Object)
      yield* call('approvals.setMode', { level: 'project', id: sender, mode: scene.sender }, person({}))
      yield* call('approvals.setMode', { level: 'project', id: reader, mode: scene.thread }, person({}))
      const from = yield* call('threads.create', { title: 'from', project: sender }, person({ project: sender }))
      const on = yield* call('threads.create', { title: 'on', project: reader }, person({ project: reader }))
      yield* call('messages.send', { thread: on.id, parts: [{ _tag: 'Text', text: 'go' }] }, person({ project: reader }))
      const start = { threadId: on.id, model: 'scripted/default', wait: true }
      const exit = yield* Effect.exit(call('agent.run', start, agent({ project: sender, thread: from.id })))
      const states = (project: string) =>
        Effect.map(kernel.invokeEncoded('runs.list', { threadId: on.id, project }).pipe(withInvocation(person({}))), runs =>
          Array.isArray(runs) ? runs.map(run => String(Object(run).state)) : [],
        )

      return { went: Exit.isSuccess(exit), said: JSON.stringify(exit), runs: { thread: yield* states(reader), sender: yield* states(sender) } }
    }).pipe(
      Effect.provide(
        local({ project: null, builtins: () => builtins, pluginLoad: 'off', eventsBackend: 'in-process' }).pipe(
          Layer.provideMerge(NodeServices.layer),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } }))),
        ),
      ),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe.concurrent('a turn an agent starts on a thread of another project', () => {
  // Each row boots the whole plugin set on a home of its own.
  it.live(
    'asks nothing where the thread’s project asks nothing, and is a run of that project',
    () =>
      Effect.gen(function* () {
        const { runs, said } = yield* turn({ sender: 'ask', thread: 'full-access' })
        assert.deepStrictEqual(runs, { thread: ['completed'], sender: [] }, said)
      }),
    60_000,
  )

  it.live(
    'asks where the thread’s project asks, whatever the sender’s own does',
    () =>
      Effect.gen(function* () {
        const { runs, said } = yield* turn({ sender: 'full-access', thread: 'ask' })
        assert.deepStrictEqual(runs, { thread: ['waitingApproval'], sender: [] }, said)
      }),
    60_000,
  )

  it.live(
    'does not start once the sender’s project has spent its budget',
    () =>
      Effect.gen(function* () {
        const { went, runs, said } = yield* turn({ sender: 'full-access', thread: 'full-access', spent: true })
        assert.isFalse(went, said)
        assert.include(said, 'budget')
        assert.deepStrictEqual(runs, { thread: [], sender: [] })
      }),
    60_000,
  )
})
