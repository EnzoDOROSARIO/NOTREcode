import { SecretStoresOptions } from '@notrecode/secret-stores/settings'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * `secrets.set` / `secrets.remove` / `secrets.backends` (`notre secrets set`, Settings › Secrets): a pasted key stored on
 * this machine behind one backend contract, resolved after the environment. On by default: the plain 0600 file ships
 * here, and the OS keyring and vault backends register themselves when their plugins load; `doctor` names the store a
 * new key lands in, and says so when that is a plain file.
 */
export const secretStoresBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'secret-stores',
    description:
      'Store a pasted key on this machine and resolve secret:ALIAS from it after the environment: the plain 0600 file on every platform, the OS keyring and other vaults as their plugins load.',
    enabledByDefault: true,
    config: SecretStoresOptions,
    manifest: {
      tags: ['security'],
      area: 'data',
      name: 'Secret stores',
      capabilities: {
        operations: ['secrets.backends', 'secrets.set', 'secrets.remove', 'secrets.lookup', 'secrets.backend.*'],
        permissions: ['fs', 'secrets'],
      },
    },
    // Loaded only when enabled; the module reaches the file store, never another plugin's runtime. The decoded config
    // decides the lookup order and where a new key is written (`secret-stores.order`, `secret-stores.writeTo`).
    load: async config => [(await loadPlugin('@notrecode/secret-stores')).secretStoresPlugin({ order: config.order, writeTo: config.writeTo })],
  })
