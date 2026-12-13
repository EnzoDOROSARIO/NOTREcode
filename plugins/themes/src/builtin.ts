import { Schema } from 'effect'

/** The themes carry no settings: which one paints is `web.theme`. */
const ThemesOptions = Schema.Struct({})

/**
 * The `themes` built-in entry, as data (the runtime builds it with its own `builtin()`, `distribution-entries.ts`). On by
 * default: it adds no operation, table or fiber, only the dshfiles themes Settings › Appearance offers; a theme's
 * decoration loads in the page only while that theme shows, and never moves until the person turns motion on.
 */
export const themesBuiltin = {
  id: 'themes',
  description:
    "The dshfiles themes for the web UI: Neutral, Slate blue, Moss, Warm contrast, Dracula and the gallery's pictures (Koi Pond, Night Reef, Aurora…).",
  enabledByDefault: true,
  config: ThemesOptions,
  manifest: { tags: ['ui'] as const, area: 'general' as const, name: 'Themes' },
  // The plugin stays lazily imported: a boot never evaluates it until the entry is enabled.
  load: async () => {
    const { themesPlugin } = await import('./index.ts')
    return [themesPlugin()]
  },
}
