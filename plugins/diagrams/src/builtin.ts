import { Schema } from 'effect'

const DiagramsOptions = Schema.Struct({})

/**
 * The `diagrams` built-in entry, as data (the runtime builds it with its own `builtin()`, `distribution-entries.ts`).
 * On by default: it adds no operation and spends nothing; the renderer loads with the first diagram a page draws.
 */
export const diagramsBuiltin = {
  id: 'diagrams',
  description: 'Mermaid fences in answers and notes drawn as diagrams, in a sandboxed frame.',
  enabledByDefault: true,
  config: DiagramsOptions,
  manifest: { tags: ['ui'] as const, area: 'general' as const, name: 'Diagrams' },
  // The plugin stays lazily imported: a boot never evaluates it until the entry is enabled.
  load: async () => {
    const { diagramsPlugin } = await import('./index.ts')
    return [diagramsPlugin()]
  },
}
