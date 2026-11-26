import { AgentLoopSettings, agentLoopPlugin, ThreadSettings } from '@maocode/agent-loop'
import { AiAccountsOptions } from '@maocode/ai-accounts/options'
import { modelsPlugins, ModelsSettings, scriptedModels, type ScriptedStep } from '@maocode/models'
import { withConfigBuiltin } from '@maocode/config/builtin'
import { pluginManagerBuiltin } from '@maocode/plugin-manager/builtin'
import { builtin, builtinPlugins, type BuiltinPlugin } from '@maocode/runtime'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { definePlugin, type Plugin } from '@maocode/kernel'
import { Effect, type FileSystem, Layer, type Path, Schema } from 'effect'
import { FetchHttpClient } from 'effect/http'
import type { ChildProcessSpawner } from 'effect/process'
import type { SqlClient } from 'effect/sql'

const NoConfig = Schema.Struct({})

type PlatformServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner

/** The tools the dev agent may call: the demo plugin's (`demo.write` has an `ask` guard) and its goal tools. */
export const demoAgentTools: ReadonlyArray<string> = ['demo.write', 'demo.notify', 'goals.get', 'goals.create', 'goals.complete', 'goals.block', 'goals.extend']

/** Read-only file tools, offered by `--core-tools` so a real model can inspect the project without a guard. */
export const coreReadTools: ReadonlyArray<string> = ['fs.read', 'fs.glob', 'fs.grep']

/** Provides a plugin's setup with services the runtime does not own; they live and die with the plugin's generation. */
const withSetupServices = <Rest, A>(plugin: Plugin<Rest | A>, services: Layer.Layer<A>): Plugin<Rest> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

export interface WebProfileOptions {
  readonly scriptedTurns: ReadonlyArray<ScriptedStep> | undefined
  /** The project root the core tools resolve files in; required by `coreTools`. */
  readonly project: string | null
  /** Load the file tools (`fs.read`, `fs.glob`, `fs.grep`) for a real model to inspect the project. */
  readonly coreTools: boolean
}

/** The agents the dev app runs: one default agent, the scripted model when a script was given. */
const agentLoopSettings = (options: WebProfileOptions) => {
  const tools = options.coreTools ? [...demoAgentTools, ...coreReadTools] : [...demoAgentTools]
  const settings = { agents: [{ id: 'default', tools }] }
  return options.scriptedTurns === undefined ? settings : { ...settings, defaultModel: 'scripted/default' }
}

/**
 * The kernel built-ins the web app needs: the runtime's own (threads, runs, usage, decisions), plus models and the
 * native agent loop. The dev entry passes the demo tool plugin as an extra base plugin; every capability is reached
 * through the same operations the CLI and agents use.
 */
export const webBuiltins = (options: WebProfileOptions): ReadonlyArray<BuiltinPlugin> => {
  const settings = agentLoopSettings(options)
  const tools = options.coreTools
    ? [
        builtin({
          id: 'tools',
          description: 'Read-only file tools, scoped to the project, so a real model can inspect it.',
          enabledByDefault: true,
          config: NoConfig,
          plugins: () =>
            options.project === null
              ? []
              : [
                  withSetupServices<never, Workspace | ShellJobs | PlatformServices>(
                    toolsCorePlugin(),
                    Layer.mergeAll(Workspace.layer(options.project), ShellJobs.layer, NodeServices.layer),
                  ),
                ],
        }),
      ]
    : []
  // `config` comes last: its settings registry covers every entry before it.
  return withConfigBuiltin([
    ...builtinPlugins,
    pluginManagerBuiltin,
    ...tools,
    builtin({
      id: 'models',
      description:
        'Language models: the providers named by `plugins.builtin.models.config.accounts`, and the scripted provider when MAOCODE_SCRIPTED_MODEL is set.',
      enabledByDefault: true,
      config: ModelsSettings,
      plugins: config => [
        ...modelsPlugins(config, FetchHttpClient.layer),
        ...(options.scriptedTurns === undefined ? [] : [scriptedModels({ turns: options.scriptedTurns, models: ['default', 'alt'] })]),
      ],
    }),
    builtin({
      id: 'agent-loop',
      description: 'The native agent loop (agent.run and the agent.turn run kind).',
      manifest: { requires: { plugins: ['runs', 'threads', 'models'] } },
      enabledByDefault: true,
      config: AgentLoopSettings,
      threadSettings: ThreadSettings.fields,
      plugins: config => [agentLoopPlugin({ ...settings, ...config })],
    }),
    builtin({
      id: 'ai-accounts',
      description:
        'AI accounts: Claude Code, Codex, OpenCode, Copilot and Mistral Vibe logins (one CLI profile each) and API keys, routed per turn (accounts.*).',
      enabledByDefault: true,
      config: AiAccountsOptions,
      manifest: { name: 'AI accounts', capabilities: { operations: ['accounts.*'], permissions: ['fs', 'process'] } },
      load: async config => {
        const { aiAccountsPlugin, aiAccountsModelsPlugin } = await import('@maocode/ai-accounts')
        return [withSetupServices<SqlClient.SqlClient, PlatformServices>(aiAccountsPlugin(config), NodeServices.layer), aiAccountsModelsPlugin()]
      },
    }),
  ])
}
