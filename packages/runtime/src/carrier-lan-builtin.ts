import { LanOptions } from '@notrecode/carrier-lan/config'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

export const carrierLanBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'carrier-lan',
    description: 'Try a direct TCP connection on the local network for code pairing, with the same encrypted channel and relay fallback.',
    enabledByDefault: false,
    config: LanOptions,
    manifest: { tags: ['remote'], area: 'advanced', name: 'LAN carrier', capabilities: { operations: [], permissions: ['net'] } },
    load: async config => [(await loadPlugin('@notrecode/carrier-lan')).carrierLanPlugin(config)],
  })
