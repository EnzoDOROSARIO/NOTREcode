import { Schema } from 'effect'

const CatchUpOptions = Schema.Struct({})

/**
 * The `catch-up` built-in entry, as data (the runtime builds it with its own `builtin()`, `builtin-entries.gen.ts`).
 * Off by default: it moves where a thread opens, which a person should choose, and it reads up to 500 messages per
 * recap.
 */
export const catchUpBuiltin = {
  id: 'catch-up',
  description: 'Open a thread at its first unread message, with a row saying what happened since you left.',
  enabledByDefault: false,
  config: CatchUpOptions,
  manifest: {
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
