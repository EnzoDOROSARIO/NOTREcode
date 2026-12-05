import { RelayOptions } from '@maocode/relay/config'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { adminOperations, exposureOf } from './exposure.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * Phone and helper access through an end-to-end encrypted relay (`devices.*`, `relay.*`, and the pairing protocol's
 * `pairing.*`). Off by default, like Paseo's relay: it dials out to a third party. When on, `mao pair` mints pairing
 * links and `mao serve` holds the relay connection (`relay.serve`); a paired device gets `@default` unless its pairing
 * listed more, expanded with `exposureOf`.
 *
 * The pairing contract comes with it: this built-in is what gives an installation a way to pair, and the relay's own
 * `link` and `code` methods are the two it ships. Another method (assist's `invite`) appends its row the same way.
 */
export const relayBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'relay',
    description: 'Reach this installation from a phone or a helper through an end-to-end encrypted relay: QR and code pairing, devices, revocation.',
    enabledByDefault: false,
    config: RelayOptions,
    manifest: { tags: ['remote'], area: 'advanced', name: 'Relay', capabilities: { operations: ['devices.*', 'relay.*', 'pairing.*'], permissions: ['net'] } },
    load: async config => [
      (await loadPlugin('@maocode/relay')).relayPlugin({ ...config, expandExposure: exposureOf, adminExposure: adminOperations }),
      (await loadPlugin('@maocode/pairing')).pairingPlugin(),
    ],
  })
