import { Schema } from 'effect'

const CatchUpOptions = Schema.Struct({})

/**
 * The `catch-up` built-in entry, as data (the runtime builds it with its own `builtin()`, `distribution-entries.ts`).
 * On by default: it spends no tokens or money, only a few message reads when a thread opens on its "Since you left" line.
 */
export const catchUpBuiltin = {
  id: 'catch-up',
  description: 'Open a thread at its first unread message, with a row saying what happened since you left.',
  enabledByDefault: true,
  config: CatchUpOptions,
  manifest: {
    tags: ['ui', 'collaboration'] as const,
    area: 'general' as const,
    name: 'Catch-up',
    requires: { plugins: ['threads'] },
    capabilities: { operations: ['catchUp.*'] },
  },
  // The plugin stays lazily imported: a boot never evaluates it until the entry is enabled.
  load: async () => {
    const { catchUpPlugin } = await import('./index.ts')
    return [catchUpPlugin()]
  },
}
