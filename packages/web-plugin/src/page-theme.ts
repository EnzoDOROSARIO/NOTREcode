import { Context, type Effect, Schema } from 'effect'

export const themeModes = ['system', 'light', 'dark'] as const
export const ThemeMode = Schema.Literals(themeModes)
export type ThemeMode = typeof ThemeMode.Type

export const themeModeLabels = { system: 'System', light: 'Light', dark: 'Dark' } satisfies Readonly<Record<ThemeMode, string>>

/** A pick from a theme view: a scheme, a theme by id, or both; what it leaves out stays as the page paints it. */
interface ThemePick {
  readonly mode?: ThemeMode | undefined
  readonly name?: string | undefined
}

/** The theme the page paints, as the installation keeps it in `web.theme` (a JSON value, hence a type and no interface). */
type PaintedTheme = {
  readonly mode: ThemeMode
  readonly name: string
  readonly motion?: boolean
  readonly fps?: number
}

/**
 * The page's theme as its host paints it: a plugin's view (the setup page's theme screen) reads what this browser painted
 * last and paints a pick at once, contributed colours and decoration included, without knowing how the host draws it.
 * Saving the pick for the installation (`web.theme`) stays the view's own write. `paint` is best effort: a page that
 * cannot read the contributions keeps the rules it painted last.
 */
export class PageThemeHost extends Context.Service<
  PageThemeHost,
  {
    readonly stored: () => PaintedTheme
    readonly paint: (pick: ThemePick) => Effect.Effect<PaintedTheme>
  }
>()('notrecode/web/PageThemeHost') {}
