import * as NodeServices from '@effect/platform-node/NodeServices'
import { AgentLoopSettings, agentLoopPlugin, ThreadSettings } from '@maocode/agent-loop'
import { type AgentsOptions, agentsBuiltin } from '@maocode/agents/builtin'
import { agentsPlugin } from '@maocode/agents'
import { withConfigBuiltin } from '@maocode/config/builtin'
import type { Kernel } from '@maocode/kernel'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@maocode/models'
import { builtin, builtinPlugins, local, type Runtime } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'

/** A fresh installation home. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-agents-' })
  return { home: path.join(root, 'home') }
})

/**
 * One process lifetime on `home`: the local runtime profile with the config built-in, the scripted provider and the
 * agent loop built from its own configuration, as a release boots it, so an agent the directory saves reaches the loop.
 */
export const session = <A, E>(
  options: { readonly home: string; readonly turns: ReadonlyArray<ScriptedStep>; readonly agents?: AgentsOptions },
  use: Effect.Effect<A, E, Kernel | Runtime>,
) => {
  const extra = [
    builtin({
      id: 'models',
      description: 'Models with the scripted provider.',
      enabledByDefault: true,
      config: Schema.Struct({}),
      plugins: () => [modelsPlugin(), scriptedModels({ turns: options.turns, models: ['default', 'fast'] })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: AgentLoopSettings,
      threadSettings: ThreadSettings.fields,
      load: async config => [agentLoopPlugin({ ...config, defaultModel: 'scripted/default' })],
    }),
  ]
  const agents = options.agents
  const entries =
    agents === undefined
      ? builtinPlugins
      : builtinPlugins.map(entry => (entry.id === 'agents' ? builtin({ ...agentsBuiltin, load: async () => [agentsPlugin(agents)] }) : entry))
  const runtime = local({ project: null, pluginLoad: 'off', builtins: withConfigBuiltin([...entries, ...extra]), plugins: [] })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: options.home } })))
  return use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
}
