import { WorkflowsConfig } from './contracts.ts'

/**
 * Workflows (`workflows.run`). On by default because nothing runs until someone asks for a workflow: no table is read
 * and no trigger exists before the call. Each step is a delegated subagent turn, so a run spends tokens only when it is
 * invoked, and a step that fails skips its dependents instead of retrying them.
 */
export const workflowsBuiltin = {
  id: 'workflows',
  description: 'Run a DAG of subagent steps: a prompt may embed a finished step’s answer, and a failed step skips its dependents.',
  enabledByDefault: true,
  config: WorkflowsConfig,
  manifest: {
    tags: ['agents'] as const,
    area: 'models' as const,
    requires: { plugins: ['threads', 'runs', 'delegation', 'triggers'], operations: ['agent.run'] },
    capabilities: { operations: ['workflows.run'] },
  },
  load: async (config: WorkflowsConfig) => {
    const { workflowsPlugin } = await import('./plugin.ts')
    return [workflowsPlugin(config)]
  },
}
