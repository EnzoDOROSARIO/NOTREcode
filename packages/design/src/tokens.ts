/**
 * The raw design values and the semantic color table, as plain data with no build-time dependency: the web preset
 * (`preset.ts`) and another renderer (the TUI's paint adapter) resolve the same numbers from here, so the two channels
 * cannot drift. Only `preset.ts` turns these into YumCSS conditions; importing this module loads no CSS tooling.
 */

/**
 * The raw ramps. A view never reads one: semantic names follow `prefers-color-scheme` and the active theme, these are
 * what they resolve to. `rgb(… / x)` values are translucent by design and cannot paint a terminal cell (see
 * `OpaqueSemanticColor`).
 */
export const colorTokens = {
  // Graphite, light: a neutral ramp so the content carries the color (apps/web/DESIGN.md, "Color").
  '$gray-0': '#ffffff',
  '$gray-25': '#fafafa',
  '$gray-50': '#f4f4f5',
  '$gray-75': '#efeff1',
  '$gray-100': '#e9e9ec',
  '$gray-150': '#e3e3e6',
  '$gray-200': '#d4d4d8',
  '$gray-500': '#5f5f66',
  '$gray-600': '#48484f',
  '$gray-900': '#171717',
  // Graphite, dark: depth from surface steps and hairlines, not shadows.
  '$graphite-50': '#ededed',
  '$graphite-400': '#a1a1a6',
  '$graphite-500': '#95959c',
  '$graphite-700': '#3a3a3e',
  '$graphite-750': '#2e2e32',
  '$graphite-800': '#28282b',
  '$graphite-850': '#232325',
  '$graphite-880': '#1c1c1e',
  '$graphite-900': '#141415',
  '$graphite-950': '#0f0f10',
  '$shade-hover': 'rgb(0 0 0 / 0.04)',
  '$shade-active': 'rgb(0 0 0 / 0.07)',
  '$light-hover': 'rgb(255 255 255 / 0.05)',
  '$light-active': 'rgb(255 255 255 / 0.08)',
  '$scrim-light': 'rgb(0 0 0 / 0.2)',
  '$scrim-dark': 'rgb(0 0 0 / 0.55)',
  '$scrim-drawer': 'rgb(0 0 0 / 0.36)',
  // Cobalt: the one accent (selection, focus, links, unread). Ink shades keep 4.5:1 on every surface.
  '$cobalt-50': '#eef2fd',
  '$cobalt-500': '#2f5bd8',
  '$cobalt-300': '#7c9cff',
  '$cobalt-950': '#18203a',
  // Status, toned to sit inside the ramp.
  '$green-50': '#e8f5ec',
  '$green-600': '#15803d',
  '$green-700': '#166534',
  '$green-400': '#4cc38a',
  '$green-950': '#11261a',
  '$amber-50': '#fdf3e2',
  '$amber-700': '#b45309',
  '$amber-400': '#f5a524',
  '$amber-950': '#2b1f0b',
  '$red-50': '#fdecec',
  '$red-700': '#c62828',
  '$red-400': '#ff6b6b',
  '$red-950': '#2e1213',
  // The model makers' own brand colours (provider marks and dots), as DSH's account glyphs paint them.
  '$brand-anthropic': '#d97757',
  '$brand-openai': '#10a37f',
  '$brand-mistral': '#fa520f',
  '$brand-google': '#4285f4',
  '$brand-deepseek': '#4d6bfe',
  '$red-800': '#a11d1d',
  '$red-300': '#ff9b9b',
  '$green-800': '#14532d',
  '$green-300': '#86efac',
  '$amber-800': '#92400e',
  '$amber-300': '#fcd34d',
  '$cobalt-700': '#1d3fa8',
  '$cobalt-200': '#a9bfff',
  // Stone (warm, light) and umber (warm, dark): the warm theme's neutrals.
  '$stone-0': '#fffdf9',
  '$stone-25': '#faf7f2',
  '$stone-50': '#f3eee6',
  '$stone-75': '#ede6dc',
  '$stone-150': '#e3dace',
  '$stone-200': '#d3c7b8',
  '$stone-500': '#625649',
  '$stone-600': '#4c4238',
  '$stone-900': '#1f1a15',
  '$umber-50': '#efe8de',
  '$umber-400': '#b3a796',
  '$umber-500': '#a59886',
  '$umber-700': '#423a32',
  '$umber-800': '#302a24',
  '$umber-850': '#28231e',
  '$umber-880': '#211d19',
  '$umber-900': '#191613',
  '$umber-950': '#13110e',
  // Clay: the warm theme's accent.
  '$clay-50': '#fbede4',
  '$clay-300': '#f0a47c',
  '$clay-600': '#b4532a',
  '$clay-700': '#9a4420',
  '$clay-950': '#3a2015',
  // Ink: the high-contrast theme's ramp.
  '$ink-50': '#f2f2f2',
  '$ink-100': '#e6e6e6',
  '$ink-200': '#cccccc',
  '$ink-400': '#9a9a9a',
  '$ink-500': '#6b6b6b',
  '$ink-700': '#333333',
  '$ink-800': '#1f1f1f',
  '$ink-900': '#1a1a1a',
  '$ink-950': '#0a0a0a',
  '$ink-1000': '#000000',
} as const

/** An 8 px scale with quarter steps (a 4 px grid); `px` is the hairline, negative steps pull a row into its gutter. */
export const spacingTokens = {
  '-1.5': '-12px',
  '-1': '-8px',
  0: '0',
  px: '1px',
  0.25: '2px',
  0.5: '4px',
  0.75: '6px',
  1: '8px',
  1.25: '10px',
  1.5: '12px',
  1.75: '14px',
  2: '16px',
  2.5: '20px',
  3: '24px',
  4: '32px',
  5: '40px',
  6: '48px',
} as const

export type SpacingStep = keyof typeof spacingTokens

/** The built-in themes, in the order Settings offers them. `default` is graphite and cobalt (apps/web/DESIGN.md). */
export const themeNames = ['default', 'warm', 'contrast'] as const
export type ThemeName = (typeof themeNames)[number]

/** Each semantic color as `[light, dark]` token references, per theme. */
const defaultColors = {
  bg: ['colors.$gray-25', 'colors.$graphite-900'],
  'bg-sidebar': ['colors.$gray-50', 'colors.$graphite-950'],
  'bg-raised': ['colors.$gray-0', 'colors.$graphite-880'],
  'bg-muted': ['colors.$gray-75', 'colors.$graphite-850'],
  'bg-code': ['colors.$gray-50', 'colors.$graphite-950'],
  'bg-hover': ['colors.$shade-hover', 'colors.$light-hover'],
  'bg-active': ['colors.$shade-active', 'colors.$light-active'],
  'bg-inverse': ['colors.$gray-900', 'colors.$graphite-50'],
  border: ['colors.$gray-150', 'colors.$graphite-800'],
  'border-strong': ['colors.$gray-200', 'colors.$graphite-700'],
  // A hairline is decoration (`border`), an edge is information: a field's edge and the edge of a selected row both have
  // to be seen, so they come from the text ramp at 3:1 (WCAG 1.4.11) instead of the surface ramp.
  'field-edge': ['colors.$gray-500', 'colors.$graphite-500'],
  'selected-edge': ['colors.$gray-600', 'colors.$graphite-400'],
  // A control that is on, drawn neutral: the inverse fill, so checked never borrows the accent (selection is cobalt).
  'control-on': ['colors.$gray-900', 'colors.$graphite-50'],
  'control-on-fg': ['colors.$gray-0', 'colors.$graphite-950'],
  fg: ['colors.$gray-900', 'colors.$graphite-50'],
  'fg-muted': ['colors.$gray-600', 'colors.$graphite-400'],
  'fg-subtle': ['colors.$gray-500', 'colors.$graphite-500'],
  'fg-inverse': ['colors.$gray-0', 'colors.$graphite-950'],
  backdrop: ['colors.$scrim-light', 'colors.$scrim-dark'],
  scrim: ['colors.$scrim-drawer', 'colors.$scrim-dark'],
  accent: ['colors.$cobalt-500', 'colors.$cobalt-300'],
  'accent-fg': ['colors.$gray-0', 'colors.$graphite-950'],
  'accent-subtle': ['colors.$cobalt-50', 'colors.$cobalt-950'],
  'accent-ink': ['colors.$cobalt-500', 'colors.$cobalt-300'],
  success: ['colors.$green-600', 'colors.$green-400'],
  'success-subtle': ['colors.$green-50', 'colors.$green-950'],
  'success-ink': ['colors.$green-700', 'colors.$green-400'],
  warning: ['colors.$amber-700', 'colors.$amber-400'],
  'warning-subtle': ['colors.$amber-50', 'colors.$amber-950'],
  'warning-ink': ['colors.$amber-700', 'colors.$amber-400'],
  danger: ['colors.$red-700', 'colors.$red-400'],
  'danger-subtle': ['colors.$red-50', 'colors.$red-950'],
  'danger-ink': ['colors.$red-700', 'colors.$red-400'],
  focus: ['colors.$cobalt-500', 'colors.$cobalt-300'],
  // A model maker's brand colour, for its mark beside an account or a model; the same in every theme.
  'maker-anthropic': ['colors.$brand-anthropic', 'colors.$brand-anthropic'],
  'maker-openai': ['colors.$brand-openai', 'colors.$brand-openai'],
  'maker-mistral': ['colors.$brand-mistral', 'colors.$brand-mistral'],
  'maker-google': ['colors.$brand-google', 'colors.$brand-google'],
  'maker-deepseek': ['colors.$brand-deepseek', 'colors.$brand-deepseek'],
} as const

type SemanticColorName = keyof typeof defaultColors
type SchemePair = readonly [light: string, dark: string]

/** Warm: stone neutrals and a terracotta accent, after the dshfiles "paper" look; status colors stay the default's. */
const warmColors = {
  ...defaultColors,
  bg: ['colors.$stone-25', 'colors.$umber-900'],
  'bg-sidebar': ['colors.$stone-50', 'colors.$umber-950'],
  'bg-raised': ['colors.$stone-0', 'colors.$umber-880'],
  'bg-muted': ['colors.$stone-75', 'colors.$umber-850'],
  'bg-code': ['colors.$stone-50', 'colors.$umber-950'],
  'bg-inverse': ['colors.$stone-900', 'colors.$umber-50'],
  border: ['colors.$stone-150', 'colors.$umber-800'],
  'border-strong': ['colors.$stone-200', 'colors.$umber-700'],
  'field-edge': ['colors.$stone-500', 'colors.$umber-500'],
  'selected-edge': ['colors.$stone-600', 'colors.$umber-400'],
  'control-on': ['colors.$stone-900', 'colors.$umber-50'],
  'control-on-fg': ['colors.$stone-0', 'colors.$umber-950'],
  fg: ['colors.$stone-900', 'colors.$umber-50'],
  'fg-muted': ['colors.$stone-600', 'colors.$umber-400'],
  'fg-subtle': ['colors.$stone-500', 'colors.$umber-500'],
  'fg-inverse': ['colors.$stone-0', 'colors.$umber-950'],
  accent: ['colors.$clay-600', 'colors.$clay-300'],
  'accent-fg': ['colors.$stone-0', 'colors.$umber-950'],
  'accent-subtle': ['colors.$clay-50', 'colors.$clay-950'],
  'accent-ink': ['colors.$clay-700', 'colors.$clay-300'],
  focus: ['colors.$clay-600', 'colors.$clay-300'],
  'maker-anthropic': ['colors.$brand-anthropic', 'colors.$brand-anthropic'],
  'maker-openai': ['colors.$brand-openai', 'colors.$brand-openai'],
  'maker-mistral': ['colors.$brand-mistral', 'colors.$brand-mistral'],
  'maker-google': ['colors.$brand-google', 'colors.$brand-google'],
  'maker-deepseek': ['colors.$brand-deepseek', 'colors.$brand-deepseek'],
} satisfies Readonly<Record<SemanticColorName, SchemePair>>

/** High contrast: pure black and white surfaces, solid borders, 7:1 text and a deeper accent. */
const contrastColors = {
  ...defaultColors,
  bg: ['colors.$gray-0', 'colors.$ink-1000'],
  'bg-sidebar': ['colors.$gray-0', 'colors.$ink-1000'],
  'bg-raised': ['colors.$gray-0', 'colors.$ink-950'],
  'bg-muted': ['colors.$ink-50', 'colors.$ink-900'],
  'bg-code': ['colors.$ink-50', 'colors.$ink-950'],
  'bg-inverse': ['colors.$ink-1000', 'colors.$gray-0'],
  border: ['colors.$ink-500', 'colors.$ink-400'],
  'border-strong': ['colors.$ink-1000', 'colors.$gray-0'],
  'field-edge': ['colors.$ink-700', 'colors.$ink-200'],
  'selected-edge': ['colors.$ink-800', 'colors.$ink-100'],
  'control-on': ['colors.$ink-1000', 'colors.$gray-0'],
  'control-on-fg': ['colors.$gray-0', 'colors.$ink-1000'],
  fg: ['colors.$ink-1000', 'colors.$gray-0'],
  'fg-muted': ['colors.$ink-800', 'colors.$ink-100'],
  'fg-subtle': ['colors.$ink-700', 'colors.$ink-200'],
  'fg-inverse': ['colors.$gray-0', 'colors.$ink-1000'],
  accent: ['colors.$cobalt-700', 'colors.$cobalt-200'],
  'accent-fg': ['colors.$gray-0', 'colors.$ink-1000'],
  'accent-subtle': ['colors.$cobalt-50', 'colors.$cobalt-950'],
  'accent-ink': ['colors.$cobalt-700', 'colors.$cobalt-200'],
  'success-ink': ['colors.$green-800', 'colors.$green-300'],
  'warning-ink': ['colors.$amber-800', 'colors.$amber-300'],
  'danger-ink': ['colors.$red-800', 'colors.$red-300'],
  focus: ['colors.$cobalt-700', 'colors.$cobalt-200'],
  'maker-anthropic': ['colors.$brand-anthropic', 'colors.$brand-anthropic'],
  'maker-openai': ['colors.$brand-openai', 'colors.$brand-openai'],
  'maker-mistral': ['colors.$brand-mistral', 'colors.$brand-mistral'],
  'maker-google': ['colors.$brand-google', 'colors.$brand-google'],
  'maker-deepseek': ['colors.$brand-deepseek', 'colors.$brand-deepseek'],
} satisfies Readonly<Record<SemanticColorName, SchemePair>>

/** Each semantic color as `[light, dark]` token references, for every built-in theme. */
export const themeColorPairs = {
  default: defaultColors,
  warm: warmColors,
  contrast: contrastColors,
} satisfies Readonly<Record<ThemeName, Readonly<Record<SemanticColorName, SchemePair>>>>

/**
 * A semantic color that paints an opaque `#rrggbb`: every one a terminal cell can carry. The translucent hover and
 * scrim values are excluded, so asking a non-terminal renderer for them is a type error rather than a silent black.
 */
export const opaqueSemanticColorNames = [
  'bg',
  'bg-sidebar',
  'bg-raised',
  'bg-muted',
  'bg-code',
  'bg-inverse',
  'border',
  'border-strong',
  'field-edge',
  'selected-edge',
  'control-on',
  'control-on-fg',
  'fg',
  'fg-muted',
  'fg-subtle',
  'fg-inverse',
  'accent',
  'accent-fg',
  'accent-subtle',
  'accent-ink',
  'success',
  'success-subtle',
  'success-ink',
  'warning',
  'warning-subtle',
  'warning-ink',
  'danger',
  'danger-subtle',
  'danger-ink',
  'focus',
  'maker-anthropic',
  'maker-openai',
  'maker-mistral',
  'maker-google',
  'maker-deepseek',
] as const
export type OpaqueSemanticColor = (typeof opaqueSemanticColorNames)[number]

const colorByToken = new Map<string, string>(Object.entries(colorTokens))
const resolveColor = (reference: string): string => colorByToken.get(reference.replace(/^colors\./, '')) ?? reference

/** A record with each value mapped, keys kept (`Object.fromEntries` would widen them to `string`). */
const mapValues = <K extends string, A, B>(record: Readonly<Record<K, A>>, map: (value: A, key: K) => B): Record<K, B> => {
  const mapped: Partial<Record<K, B>> = {}
  for (const key in record) mapped[key] = map(record[key], key)
  // SAFETY: the loop wrote every key of `record`, so `mapped` is total.
  return mapped as Record<K, B>
}

const paintedBy = (colors: Readonly<Record<SemanticColorName, SchemePair>>, scheme: 0 | 1): Record<SemanticColorName, string> =>
  mapValues(colors, pair => resolveColor(pair[scheme]))

/** Each semantic color as the value a scheme paints, for checks (contrast, DESIGN.md agreement) and other renderers. */
export const semanticColors = {
  light: paintedBy(themeColorPairs.default, 0),
  dark: paintedBy(themeColorPairs.default, 1),
  /** Every built-in theme, both schemes. */
  themes: mapValues(themeColorPairs, colors => ({ light: paintedBy(colors, 0), dark: paintedBy(colors, 1) })),
}
