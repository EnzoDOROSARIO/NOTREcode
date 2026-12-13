import { Schema } from 'effect'

/**
 * The `docklayout` built-in entry, as data (the runtime builds it with its own `builtin()`, `builtin-entries.gen.ts`). On
 * by default: it creates two small SQLite tables once and does nothing until a client reads or saves a layout. Imported
 * lazily, so a boot that never serves a UI evaluates only this entry.
 */
export const docklayoutBuiltin = {
  id: 'docklayout',
  description: 'Dockable panel layouts per device and named presets.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  manifest: { tags: ['ui'] as const, area: 'general' as const, name: 'Docklayout', capabilities: { operations: ['docklayout.*'], permissions: [] } },
  load: async () => {
    const { layoutPlugin } = await import('./plugin.ts')
    return [layoutPlugin()]
  },
}
