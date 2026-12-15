import { LanOptions } from './config.ts'

/** A direct TCP path on the local network for code pairing. Off by default: it opens a listener only when asked. */
export const carrierLanBuiltin = {
  id: 'carrier-lan',
  description: 'Try a direct TCP connection on the local network for code pairing, with the same encrypted channel and relay fallback.',
  enabledByDefault: false,
  config: LanOptions,
  manifest: {
    tags: ['remote'] as const,
    area: 'advanced' as const,
    name: 'LAN carrier',
    capabilities: { operations: [], permissions: ['net'] as const },
  },
  load: async (config: LanOptions) => {
    const { carrierLanPlugin } = await import('./plugin.ts')
    return [carrierLanPlugin(config)]
  },
}
