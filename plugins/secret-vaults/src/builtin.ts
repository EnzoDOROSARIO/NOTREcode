import { SecretVaultsOptions } from './settings.ts'

/**
 * Read `secret:ALIAS` from the vault CLIs this machine has: the user's `secret` CLI, 1Password (`op`), Bitwarden
 * (`bw`), pass and Doppler. Off by default and read-only in v1: the plugin detects each CLI, checks that it is
 * unlocked or signed in, and reads only the aliases the user mapped to a vault item; it never writes or deletes one, so
 * `notre secrets set` still stores in the OS keyring or the plain file.
 */
export const secretVaultsBuiltin = {
  id: 'secret-vaults',
  description:
    'Read secret:ALIAS from the vault CLIs this machine has: the `secret` CLI, 1Password, Bitwarden, pass and Doppler. Off by default and read-only: map each alias to its vault item, and the vault keeps owning the value.',
  enabledByDefault: false,
  config: SecretVaultsOptions,
  manifest: {
    tags: ['security', 'integrations'] as const,
    area: 'data' as const,
    name: 'Secret vaults',
    // The backend seams (`secrets.backends`, `secrets.backend.*`) come from secret-stores; without it this plugin's
    // contributions stay inert instead of failing the boot.
    requires: { plugins: ['secret-stores'] },
    capabilities: { permissions: ['fs', 'process', 'secrets'] as const },
  },
  load: async (config: SecretVaultsOptions) => {
    const { secretVaultsPlugin } = await import('./plugin.ts')
    return [secretVaultsPlugin({ vaults: config })]
  },
}
