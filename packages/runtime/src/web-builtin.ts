import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'

/** The color scheme the web UI paints: the operating system's, or one picked. */
export const webThemeModes = ['system', 'light', 'dark'] as const
/** The web UI's built-in themes (`@maocode/design` `themeNames`; `apps/web/test/theme.test.ts` keeps the two lists equal). */
export const webThemeNames = ['default', 'warm', 'contrast'] as const

export const WebTheme = Schema.Struct({
  mode: Schema.Literals(webThemeModes).annotate({ description: 'Follow the system, or always light or dark.' }),
  name: Schema.Literals(webThemeNames).annotate({ description: 'default (graphite), warm (stone and clay) or contrast (high contrast).' }),
})

const WebConfig = Schema.Struct({
  theme: Schema.optionalKey(
    WebTheme.annotate({
      description: 'The web UI theme: light or dark (or follow the system) and a built-in theme. Every open page follows a change.',
      default: { mode: 'system', name: 'default' },
    }),
  ),
})

/**
 * Preferences of the web UI that belong to the installation rather than to one browser: the theme. It contributes no
 * operation; the page reads `web.*` through `config.get` and follows `config.changes`, so the CLI, an agent or another
 * page changing it repaints every open page.
 */
export const webBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'web',
    description: 'Web UI preferences shared by every browser of the installation (theme).',
    enabledByDefault: true,
    config: WebConfig,
    plugins: () => [],
  })
