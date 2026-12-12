import { IntegrationQueueOptions as IntegrationQueueConfig } from '@notrecode/integration-queue/contracts'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/** What the booting process asks of the queue: a property of the host, never a setting a person can flip. */
interface QueueHost {
  /** This boot lives for one call: an enqueue records durably and starts no pump, so `notre serve` stays the only owner. */
  readonly submitOnly?: boolean
}

/**
 * The integration queue (`integrations.*`). Off by default: landing thread workspaces through a queue instead of a bare
 * `workspaces.integrate` is a workflow choice, and its setup migrates SQLite tables and starts the pump. Enable it with
 * `plugins.builtin.integration-queue.enabled: true`; `reviews.accept` and the backlog still integrate immediately.
 */
export const integrationQueueBuiltin = (host: QueueHost = {}): BuiltinPlugin =>
  builtin({
    id: 'integration-queue',
    description: 'Serialize thread landings per target: rebase, run the project checks, land, or park the entry with the recovery in the thread.',
    enabledByDefault: false,
    config: IntegrationQueueConfig,
    manifest: {
      tags: ['vcs', 'agents'],
      area: 'models',
      requires: { plugins: ['runs', 'workspace'] },
      capabilities: { operations: ['integrations.*', 'landing.*'] },
    },
    load: async config => [(await loadPlugin('@notrecode/integration-queue')).integrationQueuePlugin(config, host)],
  })
