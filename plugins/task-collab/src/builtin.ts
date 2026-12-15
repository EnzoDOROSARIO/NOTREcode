import { Schema } from 'effect'

const TaskCollabConfig = Schema.Struct({
  /** A contributor's claim length when tasks.claim names none. Default 120. */
  leaseMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_080 }))).annotate({
    description: "A contributor's claim length when tasks.claim names none. Default 120.",
  }),
  /** Contributors per task when tasks.publish names none. Default 4. */
  maxContributors: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32 }))).annotate({
    description: 'Contributors per task when tasks.publish names none. Default 4.',
  }),
})
type TaskCollabConfig = typeof TaskCollabConfig.Type

/** The `task-collab` built-in entry, as data (`tasks.*`). Off by default, like the backlog it needs. */
export const taskCollabBuiltin = {
  id: 'task-collab',
  description:
    'Task collaboration on the backlog: publish an item to a pool of agents, several claims and contributions, a verification before completion, signed receipts.',
  enabledByDefault: false,
  config: TaskCollabConfig,
  manifest: {
    tags: ['collaboration', 'agents'] as const,
    area: 'general' as const,
    name: 'Tasks',
    requires: { plugins: ['threads', 'runs', 'backlog'] },
    capabilities: { operations: ['tasks.*'] },
  },
  // Imported lazily: a boot never evaluates the plugin until the entry is enabled.
  load: async (config: TaskCollabConfig) => {
    const { taskCollabPlugin } = await import('./plugin.ts')
    return [taskCollabPlugin(config)]
  },
}
