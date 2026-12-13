import { IntegrationQueueOptions } from './contracts.ts'
import type { IntegrationQueueHost } from './plugin.ts'

const loadQueue = (host: IntegrationQueueHost) => async (config: IntegrationQueueOptions) => {
  const { integrationQueuePlugin } = await import('./plugin.ts')
  return [integrationQueuePlugin(config, host)]
}

/**
 * The integration queue (`integrations.*`). Off by default: landing thread workspaces through a queue instead of a bare
 * `workspaces.integrate` is a workflow choice, and its setup migrates SQLite tables and starts the pump. Enable it with
 * `plugins.builtin.integration-queue.enabled: true`; `reviews.accept` and the backlog still integrate immediately.
 */
export const integrationQueueBuiltin = {
  id: 'integration-queue',
  description: 'Serialize thread landings per target: rebase, run the project checks, land, or park the entry with the recovery in the thread.',
  enabledByDefault: false,
  config: IntegrationQueueOptions,
  manifest: {
    tags: ['vcs', 'agents'] as const,
    area: 'models' as const,
    requires: { plugins: ['runs', 'workspace'] },
    capabilities: { operations: ['integrations.*', 'landing.*'] },
  },
  load: loadQueue({}),
}

/** A one-shot process loads the queue submit-only: it records entries durably and starts no pump (`notre serve` owns it). */
export const integrationQueueSubmitOnlyLoad = loadQueue({ submitOnly: true })
