import { ShareLinksOptions } from '@maocode/share-links/contracts'
import { definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { RuntimeConfig } from './config.ts'

/**
 * Read-only public links to a thread (`shareLinks.*`). Off by default: publishing a thread outside the installation is
 * opt-in, and nothing is ever shared automatically. The plugin stores only token hashes, spends nothing on its own, and
 * its page reads the thread as the person who created the link. A link is managed by its creator, or by the installation
 * owner the runtime configures.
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
    load: async config => {
      const [{ shareLinksPlugin }, contracts] = await Promise.all([import('@maocode/share-links'), import('@maocode/share-links/contracts')])
      return [
        definePlugin({
          id: 'share-links',
          version: '0.1.0',
          operations: contracts.operations,
          setup: Effect.gen(function* () {
            const owner = (yield* RuntimeConfig).participant
            return yield* shareLinksPlugin({ ...config, owner }).setup
          }),
        }),
      ]
    },
  })
