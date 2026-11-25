import { ShareLinksOptions } from '@maocode/share-links/contracts'
import { builtin, type BuiltinPlugin } from './builtins.ts'

/**
 * Read-only public links to a thread (`shareLinks.*`). Off by default: publishing a thread outside the installation is
 * opt-in, and nothing is ever shared automatically. The plugin stores only token hashes, spends nothing on its own, and
 * its page reads the thread as the person who created the link.
 */
export const shareLinksBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'share-links',
    description: 'Read-only public links to a thread: one token per link, optional passphrase and expiry, redacted text-only pages.',
    enabledByDefault: false,
    config: ShareLinksOptions,
    manifest: {
      name: 'Share links',
      requires: { plugins: ['threads'] },
      capabilities: { operations: ['shareLinks.*'] },
    },
    // Imported only when the entry is enabled, so a boot that leaves it off never evaluates the plugin.
    load: async config => [(await import('@maocode/share-links')).shareLinksPlugin(config)],
  })
