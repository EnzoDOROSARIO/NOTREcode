import { NodeServices } from '@effect/platform-node'
import { agentLoopPlugin } from '@maocode/agent-loop'
import { definePlugin, Kernel, type Participant, type Plugin, withInvocation } from '@maocode/kernel'
import { instructionsPlugin } from '@maocode/instructions'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@maocode/models'
import { envelopesPlugin, reviewsPlugin } from '@maocode/reviews'
import { builtin, builtinPlugins, local, type Runtime, type RuntimeServices } from '@maocode/runtime'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { backlogGet, backlogWatch, type Item } from '../src/contracts.ts'
import { backlogPlugin, type BacklogPluginOptions } from '../src/plugin.ts'

const NoConfig = Schema.Struct({})

const withSetupServices = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-backlog-' })
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(workspace, { recursive: true })
  return { root, home: path.join(root, 'home'), workspace }
})

export interface SessionOptions {
  readonly home: string
  readonly workspace: string
  readonly turns?: ReadonlyArray<ScriptedStep>
  readonly backlog?: BacklogPluginOptions
}

/**
 * One process lifetime on the local runtime profile: scripted models, tools-core, the agent loop, reviews (every gate
 * off, as by default) and the backlog plugin configured by the test.
 */
export const session = <A, E>(options: SessionOptions, use: Effect.Effect<A, E, Kernel | Runtime>) => {
  const tools = withSetupServices(toolsCorePlugin(), Layer.mergeAll(NodeServices.layer, Workspace.layer(options.workspace), ShellJobs.layer))
  const entry = (id: string, plugins: () => ReadonlyArray<Plugin<RuntimeServices>>) =>
    builtin({ id, description: id, enabledByDefault: true, config: NoConfig, plugins: () => plugins() })
  const extra = [
    entry('models', () => [modelsPlugin(), scriptedModels({ turns: options.turns ?? [] })]),
    entry('tools', () => [tools]),
    entry('instructions', () => [instructionsPlugin({ globalRoots: [], home: options.home })]),
    entry('agent-loop', () => [agentLoopPlugin({ defaultModel: 'scripted/default' })]),
    entry('reviews', () => [reviewsPlugin({}), envelopesPlugin]),
  ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [
      ...builtinPlugins.filter(each => each.id !== 'reviews' && each.id !== 'backlog'),
      ...extra,
      builtin({ id: 'backlog', description: 'backlog', enabledByDefault: true, config: NoConfig, plugins: () => [backlogPlugin(options.backlog ?? {})] }),
    ],
    plugins: [],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: options.home } })))
  return use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
}

export const as = (principal: Participant) => withInvocation({ participant: principal, scope: {}, correlationId: `test-${principal.id}` })

/**
 * Resolves with the item once `ready(item)` holds. Race-free without polling: the watch says `Subscribed` before the
 * first read, so a change between the read and the subscription is still seen.
 */
export const untilItem = (id: string, ready: (item: Item) => boolean) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    return yield* kernel.stream(backlogWatch, {}).pipe(
      Stream.filter(change => change._tag === 'Subscribed' || change.id === id),
      Stream.mapEffect(() => Effect.map(kernel.invoke(backlogGet, { id }), detail => detail.item)),
      Stream.filter(ready),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
    )
  })
