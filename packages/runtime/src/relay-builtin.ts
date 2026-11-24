import { RelayOptions } from '@maocode/relay/config'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { exposureOf } from './exposure.ts'

/**
 * Phone access through an end-to-end encrypted relay (`devices.*`, `relay.*`). Off by default, like Paseo's relay: it
 * dials out to a third party. When on, `mao pair` mints pairing links and `mao serve` holds the relay connection
 * (`relay.serve`); a paired device gets `@default` unless its pairing listed more, expanded with `exposureOf`.
 */
export const relayBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'relay',
    description: 'Reach this installation from a phone through an end-to-end encrypted relay: QR pairing, devices, revocation.',
    enabledByDefault: false,
    config: RelayOptions,
    manifest: {
      name: 'Relay',
      capabilities: { operations: ['devices.*', 'relay.*'], permissions: ['net'] },
    },
    load: async config => [(await import('@maocode/relay')).relayPlugin({ ...config, expandExposure: exposureOf })],
  })
