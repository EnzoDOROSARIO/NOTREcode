import * as NodeServices from '@effect/platform-node/NodeServices'
import { capabilityBuiltins } from '@maocode/capability-builtins/builtins'
import type { Capability } from '@maocode/capability-builtins'
import { withConfigBuiltin } from '@maocode/config/builtin'
import type { ScriptedStep } from '@maocode/models'
import { pluginManagerBuiltin } from '@maocode/plugin-manager/builtin'
import { builtinPlugins, type BuiltinPlugin } from '@maocode/runtime'

/** The tools the dev agent may call: the demo plugin's (`demo.write` has an `ask` guard) and its goal tools. */
const demoAgentTools: ReadonlyArray<string> = ['demo.write', 'demo.notify', 'goals.get', 'goals.create', 'goals.complete', 'goals.block', 'goals.extend']

/** Read-only file tools, offered by `--core-tools` so a real model can inspect the project without a guard. */
const coreReadTools: ReadonlyArray<string> = ['fs.read', 'fs.glob', 'fs.grep']

export interface WebProfileOptions {
  readonly scriptedTurns: ReadonlyArray<ScriptedStep> | undefined
  /** The project root the core tools resolve files in; required by `coreTools`. */
  readonly project: string | null
  /** Load the file tools (`fs.read`, `fs.glob`, `fs.grep`) for a real model to inspect the project. */
  readonly coreTools: boolean
  /** Load the test-only offline demo model (`MAOCODE_OFFLINE_MODEL=1`). */
  readonly offlineModel?: boolean
}

/**
 * The capabilities the dev app turns on: the panel registry's islands read Workspaces and Checkpoints through them, and
 * the file tools are what a thread workspace branches from. A project is required by the entries that read one, so a run
 * without `--project` loads the rest only.
 */
const webCapabilities: ReadonlySet<Capability> = new Set([
  'models',
  'tools',
  'instructions',
  'memory',
  'workspace',
  'checkpoints',
  'processes',
  'agent-loop',
  'ai-accounts',
  // Settings › Past sessions reads and imports the other harnesses' sessions through `sessions.*`.
  'sessions',
])

/**
 * The kernel built-ins the web app needs: the runtime's own (threads, runs, usage, decisions), the capability built-ins
 * the CLI declares (one shared list in `@maocode/capability-builtins`), and the dev app's default agent. The dev entry
 * passes the demo tool plugin as an extra base plugin; every capability is reached through the same operations the CLI
 * and agents use.
 */
export const webBuiltins = (options: WebProfileOptions): ReadonlyArray<BuiltinPlugin> =>
  withConfigBuiltin([
    ...builtinPlugins,
    pluginManagerBuiltin,
    ...capabilityBuiltins({
      project: options.project,
      platform: NodeServices.layer,
      enabled: webCapabilities,
      scriptedTurns: options.scriptedTurns,
      offlineModel: options.offlineModel === true,
      // The scripted provider lists both ids the dev UI switches a thread's model between; a turn that names none
      // starts on the first, which the agent-loop entry resolves.
      scriptedModelIds: ['default', 'alt'],
      // The dev app's one agent, with the demo tools and (with `--core-tools`) the read-only file tools.
      agentLoop: { agents: [{ id: 'default', tools: options.coreTools ? [...demoAgentTools, ...coreReadTools] : [...demoAgentTools] }] },
      // The dev app renders the web shell: the agent loop serves its timeline views from its own `ui/` folder.
      webUi: true,
    }),
  ])
