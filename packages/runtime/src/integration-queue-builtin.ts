import { IntegrationQueueOptions as IntegrationQueueConfig } from '@maocode/integration-queue/contracts'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * The integration queue (`integrations.*`). Off by default: landing thread workspaces through a queue instead of a bare
 * `workspaces.integrate` is a workflow choice, and its setup migrates SQLite tables and starts the pump. Enable it with
 * `plugins.builtin.integration-queue.enabled: true`; `reviews.accept` and the backlog still integrate immediately.
 */
export const integrationQueueBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'integration-queue',
    description: 'Serialize thread landings per target: rebase, run the project checks, land, or park the entry with the recovery in the thread.',
    enabledByDefault: false,
    config: IntegrationQueueConfig,
    manifest: { requires: { plugins: ['runs', 'workspace'] }, capabilities: { operations: ['integrations.*'] } },
    load: async config => [(await loadPlugin('@maocode/integration-queue')).integrationQueuePlugin(config)],
  })
