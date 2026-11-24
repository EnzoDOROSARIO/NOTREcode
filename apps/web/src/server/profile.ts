import { AgentLoopSettings, agentLoopPlugin, ThreadSettings } from '@maocode/agent-loop'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@maocode/models'
import { withConfigBuiltin } from '@maocode/config/builtin'
import { pluginManagerBuiltin } from '@maocode/plugin-manager/builtin'
import { builtin, builtinPlugins, type BuiltinPlugin } from '@maocode/runtime'
import { Schema } from 'effect'

const NoConfig = Schema.Struct({})

/** The tools the dev agent may call: the demo plugin's (`demo.write` has an `ask` guard) and its goal tools. */
export const demoAgentTools: ReadonlyArray<string> = ['demo.write', 'demo.notify', 'goals.get', 'goals.create', 'goals.complete', 'goals.block', 'goals.extend']

/** The agents the dev app runs: one default agent, the scripted model when a script was given. */
const agentLoopSettings = (options: { readonly scriptedTurns: ReadonlyArray<ScriptedStep> | undefined }) => {
  const settings = { agents: [{ id: 'default', tools: [...demoAgentTools] }] }
  return options.scriptedTurns === undefined ? settings : { ...settings, defaultModel: 'scripted/default' }
}

/**
 * The kernel built-ins the web app needs: the runtime's own (threads, runs, usage, decisions), plus models and the
 * native agent loop. The dev entry passes the demo tool plugin as an extra base plugin; every capability is reached
 * through the same operations the CLI and agents use.
 */
export const webBuiltins = (options: { readonly scriptedTurns: ReadonlyArray<ScriptedStep> | undefined }): ReadonlyArray<BuiltinPlugin> => {
  const settings = agentLoopSettings(options)
  // `config` comes last: its settings registry covers every entry before it.
  return withConfigBuiltin([
    ...builtinPlugins,
    pluginManagerBuiltin,
    builtin({
      id: 'models',
      description: 'Language models. The dev app serves the scripted provider when MAOCODE_SCRIPTED_MODEL is set.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [
        modelsPlugin(),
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
  ])
}
