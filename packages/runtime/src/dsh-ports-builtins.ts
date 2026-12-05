import { AgentPlanOptions } from '@maocode/agent-plan/contracts'
import { definePlugin } from '@maocode/kernel'
import { PoliciesOptions } from '@maocode/policies/contracts'
import { ProjectChecksOptions } from '@maocode/project-checks/contracts'
import { ReferencesOptions } from '@maocode/references/contracts'
import { Effect, Path } from 'effect'
import type { BuiltinPlugin } from './builtins.ts'
import { builtin } from './builtin.ts'
import { PluginControl } from './plugin-control.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * DSH plugins ported natively (plans/22-dsh-ports.md): each replaces importing its `@dshfiles/*` package through
 * dsh-compat. Each migrates its own SQLite table and adds tools to every agent. Policies and references are off until
 * enabled; agent-plan is on by default, like the todo tool of Claude Code and Codex. Project checks run commands, so
 * they are off until enabled. Imported lazily: a boot with one off
 * never evaluates it.
 */
const dshPortBuiltins = (): ReadonlyArray<BuiltinPlugin> => [
  builtin({
    id: 'policies',
    description: 'Deny policies: a call matching a rule is refused whatever the approval mode (policies.list, check, save, remove).',
    enabledByDefault: false,
    config: PoliciesOptions,
    manifest: { tags: ['security'], area: 'advanced', name: 'Policies', capabilities: { operations: ['policies.*'] } },
    load: async config => [(await loadPlugin('@maocode/policies')).policiesPlugin(config)],
  }),
  builtin({
    id: 'references',
    description: 'References: named outside directories and git clones attached to a thread as read-only material in its instructions.',
    enabledByDefault: false,
    config: ReferencesOptions,
    manifest: { tags: ['agents', 'vcs'], area: 'models', name: 'References', capabilities: { operations: ['references.*'], permissions: ['fs', 'process'] } },
    load: async config => {
      const { referencesPlugin, operations } = await loadPlugin('@maocode/references')
      return [
        definePlugin({
          id: 'references',
          version: '0.1.0',
          operations,
          setup: Effect.gen(function* () {
            const control = yield* PluginControl
            const path = yield* Path.Path
            return yield* referencesPlugin({ clonesDirectory: path.join(control.home, 'references'), ...config }).setup
          }),
        }),
      ]
    },
  }),
  builtin({
    id: 'agent-plan',
    description: "Agent plans: todos.write records a thread's steps, todos.get and the thread header show step N of M with timing.",
    enabledByDefault: true,
    config: AgentPlanOptions,
    manifest: { tags: ['agents'], area: 'models', name: 'Agent plan', capabilities: { operations: ['todos.*'] } },
    load: async config => [(await loadPlugin('@maocode/agent-plan')).agentPlanPlugin(config)],
  }),
  builtin({
    id: 'project-checks',
    description: 'Project checks: declared typecheck/lint/test commands run on demand or after a turn, with receipts ("done means checks passed").',
    enabledByDefault: false,
    config: ProjectChecksOptions,
    manifest: { tags: ['vcs', 'agents'], area: 'models', name: 'Project checks', capabilities: { operations: ['checks.*'], permissions: ['process'] } },
    load: async config => [(await loadPlugin('@maocode/project-checks')).projectChecksPlugin(config)],
  }),
]

export const DshPortsRuntime = { builtins: dshPortBuiltins }
