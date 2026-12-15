import { Schema } from 'effect'

/** The `memory` built-in entry, as data. */
export const memoryBuiltin = {
  id: 'memory',
  description: 'Durable notes, ranked search and prompt-ready digests.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  manifest: { area: 'data' as const, tags: ['agents', 'storage'] as const },
  load: async () => {
    const { memoryPlugin } = await import('./index.ts')
    return [memoryPlugin()]
  },
}
