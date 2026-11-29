/**
 * The Foldkit Plus widgets paint from their own knobs, not from `--mao-*`: these are the maocode preset's, per named
 * theme, so a dialog, a tab and a switch beside a view are the same accent on the same surface (apps/web/DESIGN.md
 * "Themes"). One composed sheet names each theme under the `data-theme` attribute the preset itself repaints under, so
 * the shell's theme switch moves the widgets and the views together; a sheet built from one theme left the widgets
 * cobalt in `warm` (plans/17 WB10, retired by this file).
 *
 * `apps/web/test/theme-tokens.test.ts` converts each theme's `accent` and `bg-raised` tokens and fails when a row drifts
 * from them, which is why these rows are data and not a second palette.
 */
import { Theme, Themes } from 'foldkit-mixins/theme'
import { themeNames, type WebTheme } from './theme.ts'

/** The theme names as a union, from the page's own list (`./theme.ts` mirrors the preset). */
type ThemeName = WebTheme['name']

/** One knob row: OKLCH in the units Foldkit takes (lightness in percent, chroma, hue in degrees), per scheme. */
type Knob = readonly [hue: number, chroma: readonly [light: number, dark: number], lightness: readonly [light: number, dark: number]]

/** One theme's knobs: its accent, and the surface its widgets draw on (`bg-raised`). */
type ThemeRow = { readonly accent: Knob; readonly surface: Knob }

/** Each theme's row, as its tokens paint it. */
const rows = {
  // Graphite and cobalt (colors.$cobalt-500 / $cobalt-300, on $gray-0 / $graphite-880).
  default: { accent: [267, [0.198, 0.149], [51.8, 71.2]], surface: [0, [0, 0.004], [100, 22.7]] },
  // Stone and clay (colors.$clay-600 / $clay-300, on $stone-0 / $umber-880). A single hue serves both schemes, so it
  // sits between the light and dark accent.
  warm: { accent: [45, [0.137, 0.105], [55.7, 78.4]], surface: [74, [0.006, 0.01], [99.4, 23.4]] },
  // Pure white and black surfaces and a deeper cobalt (colors.$cobalt-700 / $cobalt-200, on $gray-0 / $ink-950).
  contrast: { accent: [267.5, [0.173, 0.094], [41.6, 81.1]], surface: [0, [0, 0], [100, 14.5]] },
} satisfies Record<ThemeName, ThemeRow>

/** A record with every theme name mapped, keys kept (`Object.fromEntries` would widen them to `string`). */
const mapThemeNames = <A>(map: (name: ThemeName) => A): Record<ThemeName, A> => {
  const mapped: Partial<Record<ThemeName, A>> = {}
  for (const name of themeNames) mapped[name] = map(name)
  // SAFETY: the loop wrote every name in `themeNames`, so `mapped` is total.
  return mapped as Record<ThemeName, A>
}

/** A knob row as Foldkit reads it; a surface names the same values `saturation`, so both share this. */
const knobsOf = ([hue, chroma, lightness]: Knob) => ({
  hue,
  chroma: { light: chroma[0], dark: chroma[1] },
  lightness: { light: lightness[0], dark: lightness[1] },
})

const themeOf = (name: ThemeName) => {
  const surface = knobsOf(rows[name].surface)
  return Theme.make({
    accent: knobsOf(rows[name].accent),
    surface: { hue: surface.hue, saturation: surface.chroma, lightness: surface.lightness },
    // The shape the shell already tuned; only the color knobs follow the theme.
    shape: { radius: 1 },
  })
}

/** Every named theme of the preset, the default shown until `data-theme` names another. */
export const foldkitThemes = Themes.make(mapThemeNames(themeOf), { initial: 'default', attribute: 'data-theme' })
