import { SelfImproveOptions } from './settings.ts'

/**
 * Self-improve (`improve.*`): collectors record friction (failed and slow calls, rejected approvals, retried runs,
 * human corrections) into the plugin's own SQLite tables; `improve.review` turns recurring signals into proposals.
 * Off on a fresh installation: it observes a person's calls, so they turn it on. The model
 * review, which spends tokens, has a switch of its own (`review.enabled`).
 */
export const selfImproveBuiltin = {
  id: 'self-improve',
  description: 'Self-improve: records friction (failed and slow calls, rejected approvals, retries, corrections) and proposes fixes; model review off.',
  enabledByDefault: false,
  config: SelfImproveOptions,
  manifest: {
    tags: ['agents', 'experimental'] as const,
    area: 'models' as const,
    name: 'Self-improve',
    capabilities: { operations: ['improve.*'] },
  },
  load: async (config: SelfImproveOptions) => {
    const { makeSelfImprovePlugin } = await import('./plugin.ts')
    return [makeSelfImprovePlugin(config)]
  },
}
