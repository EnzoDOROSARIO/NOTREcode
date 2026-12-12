import { builtin, type BuiltinPlugin } from './builtins.ts'
import { Schema } from 'effect'
import { loadPlugin } from './plugin-loaders.gen.ts'

const WorkflowsConfig = Schema.Struct({
  /** How long one step’s subagent may run before the workflow reads its state as it stands. Default 1800000. */
  stepWindowMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 86_400_000 }))).annotate({
    description: 'How long one step’s subagent may run before the workflow reads its state as it stands. Default 1800000.',
  }),
  /** How many steps of one layer run at once when a workflows.run call names none. Default 4. */
  concurrency: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))).annotate({
    description: 'How many steps of one layer run at once when a workflows.run call names none. Default 4; spend is limited by the budgets plugin.',
  }),
})

/**
 * Workflows (`workflows.run`). On by default because nothing runs until someone asks for a workflow: no table is read
 * and no trigger exists before the call. Each step is a delegated subagent turn, so a run spends tokens only when it is
 * invoked, and a step that fails skips its dependents instead of retrying them.
 */
export const workflowsBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'workflows',
    description: 'Run a DAG of subagent steps: a prompt may embed a finished step’s answer, and a failed step skips its dependents.',
    enabledByDefault: true,
    config: WorkflowsConfig,
    manifest: {
      tags: ['agents'],
      area: 'models',
      requires: { plugins: ['threads', 'runs', 'delegation', 'triggers'], operations: ['agent.run'] },
      capabilities: { operations: ['workflows.run'] },
    },
    load: async config => [(await loadPlugin('@notrecode/workflows')).workflowsPlugin(config)],
  })
