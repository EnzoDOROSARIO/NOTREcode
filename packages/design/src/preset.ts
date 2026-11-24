import { define, presetConditions, type CsstypePreset } from 'yumcss/preset'

/**
 * The maocode design system as data: every `css()` call in the web UI is checked against these tokens and conditions.
 * Raw values live here only; views use the semantic names, which follow `prefers-color-scheme`. The values and their
 * reasons are in apps/web/DESIGN.md; the Foldkit theme knobs in apps/web/src/web/entry.ts follow the same accent and ramp.
 */
const tokens = define.tokens({
  colors: {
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
  },
  /** An 8 px scale with quarter steps (a 4 px grid); `px` is the hairline, negative steps pull a row into its gutter. */
  spacing: {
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
  },
  radii: { px: '1px', xs: '4px', sm: '6px', md: '8px', lg: '12px', xl: '16px', full: '999px', round: '50%' },
  fonts: {
    sans: "Geist, Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif",
    mono: "'Geist Mono', ui-monospace, 'SF Mono', SFMono-Regular, Menlo, Consolas, monospace",
  },
  fontSizes: {
    '3xs': '11px',
    '2xs': '12px',
    xs: '12px',
    sm: '13px',
    md: '14px',
    base: '15px',
    lg: '18px',
    xl: '22px',
    code: '0.86em',
    heading: '1.2em',
  },
  fontWeights: { normal: '400', medium: '500', semibold: '600' },
  lineHeights: { none: '1', snug: '1.35', tight: '1.5', code: '1.55', base: '1.6' },
  letterSpacings: { normal: '0', open: '0.01em', display: '-0.02em' },
  durations: { instant: '0ms', fast: '120ms', base: '160ms', moderate: '200ms', slow: '280ms' },
  easings: {
    out: 'cubic-bezier(0.23, 1, 0.32, 1)',
    'in-out': 'cubic-bezier(0.77, 0, 0.175, 1)',
    drawer: 'cubic-bezier(0.32, 0.72, 0, 1)',
    hover: 'ease',
  },
  shadows: {
    'raised-light': '0 1px 2px rgb(0 0 0 / 0.05)',
    'raised-dark': 'inset 0 1px 0 rgb(255 255 255 / 0.04)',
    'popover-light': '0 0 0 1px rgb(0 0 0 / 0.06), 0 8px 24px rgb(0 0 0 / 0.08)',
    'popover-dark': '0 0 0 1px rgb(255 255 255 / 0.08), 0 12px 32px rgb(0 0 0 / 0.5)',
    'palette-light': '0 0 0 1px rgb(0 0 0 / 0.06), 0 16px 48px rgb(0 0 0 / 0.14)',
    'palette-dark': '0 0 0 1px rgb(255 255 255 / 0.08), 0 16px 48px rgb(0 0 0 / 0.6)',
    'control-dark': 'inset 0 1px 0 rgb(255 255 255 / 0.1)',
    'control-light': '0 1px 1px rgb(0 0 0 / 0.04)',
  },
})

/**
 * Light is the base; dark follows the operating system until the page picks a scheme (`data-scheme` on `<html>`, set by
 * the shell from `web.theme`). A named theme (`data-theme`) repaints the semantic colors in both schemes; the page
 * always sets `data-scheme` with it, so a theme never meets the OS media rule.
 */
const themeConditions = {
  _osDark: ['@media (prefers-color-scheme: dark)', ':root:not([data-scheme]) &'],
  _dark: ':root[data-scheme="dark"] &',
  _warm: ':root[data-theme="warm"] &',
  _warmDark: ':root[data-theme="warm"][data-scheme="dark"] &',
  _contrast: ':root[data-theme="contrast"] &',
  _contrastDark: ':root[data-theme="contrast"][data-scheme="dark"] &',
}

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
} as const

type SemanticName = keyof typeof defaultColors
type SchemePair = readonly [light: string, dark: string]

/** Warm: stone neutrals and a terracotta accent, after the dshfiles "paper" look; status colors stay the default's. */
const warmColors: Readonly<Record<SemanticName, SchemePair>> = {
  ...defaultColors,
  bg: ['colors.$stone-25', 'colors.$umber-900'],
  'bg-sidebar': ['colors.$stone-50', 'colors.$umber-950'],
  'bg-raised': ['colors.$stone-0', 'colors.$umber-880'],
  'bg-muted': ['colors.$stone-75', 'colors.$umber-850'],
  'bg-code': ['colors.$stone-50', 'colors.$umber-950'],
  'bg-inverse': ['colors.$stone-900', 'colors.$umber-50'],
  border: ['colors.$stone-150', 'colors.$umber-800'],
  'border-strong': ['colors.$stone-200', 'colors.$umber-700'],
  fg: ['colors.$stone-900', 'colors.$umber-50'],
  'fg-muted': ['colors.$stone-600', 'colors.$umber-400'],
  'fg-subtle': ['colors.$stone-500', 'colors.$umber-500'],
  'fg-inverse': ['colors.$stone-0', 'colors.$umber-950'],
  accent: ['colors.$clay-600', 'colors.$clay-300'],
  'accent-fg': ['colors.$stone-0', 'colors.$umber-950'],
  'accent-subtle': ['colors.$clay-50', 'colors.$clay-950'],
  'accent-ink': ['colors.$clay-700', 'colors.$clay-300'],
  focus: ['colors.$clay-600', 'colors.$clay-300'],
}

/** High contrast: pure black and white surfaces, solid borders, 7:1 text and a deeper accent. */
const contrastColors: Readonly<Record<SemanticName, SchemePair>> = {
  ...defaultColors,
  bg: ['colors.$gray-0', 'colors.$ink-1000'],
  'bg-sidebar': ['colors.$gray-0', 'colors.$ink-1000'],
  'bg-raised': ['colors.$gray-0', 'colors.$ink-950'],
  'bg-muted': ['colors.$ink-50', 'colors.$ink-900'],
  'bg-code': ['colors.$ink-50', 'colors.$ink-950'],
  'bg-inverse': ['colors.$ink-1000', 'colors.$gray-0'],
  border: ['colors.$ink-500', 'colors.$ink-400'],
  'border-strong': ['colors.$ink-1000', 'colors.$gray-0'],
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
}

const themeColors: Readonly<Record<ThemeName, Readonly<Record<SemanticName, SchemePair>>>> = {
  default: defaultColors,
  warm: warmColors,
  contrast: contrastColors,
}

/** A record with each value mapped, keys kept (`Object.fromEntries` would widen them to `string`). */
const mapRecord = <K extends string, A, B>(record: Readonly<Record<K, A>>, map: (value: A, key: K) => B): Record<K, B> => {
  const mapped: Partial<Record<K, B>> = {}
  for (const key in record) mapped[key] = map(record[key], key)
  // SAFETY: the loop wrote every key of `record`, so `mapped` is total.
  return mapped as Record<K, B>
}

const elevationPair = (light: string, dark: string) => ({ base: light, _osDark: dark, _dark: dark })

const themed = tokens.defineSemanticTokens(
  { base: '', ...themeConditions },
  {
    semantic: mapRecord(defaultColors, ([light, dark], name) => ({
      base: light,
      _osDark: dark,
      _dark: dark,
      _warm: warmColors[name][0],
      _warmDark: warmColors[name][1],
      _contrast: contrastColors[name][0],
      _contrastDark: contrastColors[name][1],
    })),
    elevation: {
      raised: elevationPair('shadows.raised-light', 'shadows.raised-dark'),
      popover: elevationPair('shadows.popover-light', 'shadows.popover-dark'),
      palette: elevationPair('shadows.palette-light', 'shadows.palette-dark'),
      control: elevationPair('shadows.control-light', 'shadows.control-dark'),
    },
  },
)

const rawColors: Readonly<Record<string, string>> = tokens.colors
const resolveColor = (reference: string): string => rawColors[reference.replace(/^colors\./, '')] ?? reference

const paintedBy = (colors: Readonly<Record<SemanticName, SchemePair>>, scheme: 0 | 1): Record<SemanticName, string> =>
  mapRecord(colors, pair => resolveColor(pair[scheme]))

/** Each semantic color as the value a scheme paints, for checks (contrast, DESIGN.md agreement) and the gallery. */
export const semanticColors = {
  light: paintedBy(defaultColors, 0),
  dark: paintedBy(defaultColors, 1),
  /** Every built-in theme, both schemes. */
  themes: mapRecord(themeColors, colors => ({ light: paintedBy(colors, 0), dark: paintedBy(colors, 1) })),
}

/**
 * The plugin styling contract: readable, prefixed custom-property names, emitted because `createCss` asks for
 * `tokenVariableNames: 'authored'`. A plugin's own compiled CSS, plain CSS or Tailwind reads `var(--mao-color-fg)`
 * instead of an opaque hash. Runtime-installed plugins build against these names, so renaming one is a breaking
 * change; the documented list lives in apps/web/README.md ("Styling a plugin view").
 */
/** One token group: plain values, or condition-aware value maps (the semantic layer). */
type TokenGroup = Readonly<Record<string, string | Readonly<Record<string, string>>>>

const authoredNames = (prefix: string, group: TokenGroup): Record<string, string> =>
  Object.fromEntries(
    Object.keys(group).map(name => [
      name,
      `${prefix}-${name
        .replace(/^\$/, '')
        .replace(/^-(?=\d)/, 'neg-')
        .replaceAll('.', '-')}`,
    ]),
  )

const tokenVariables = {
  colors: authoredNames('mao-color', tokens.colors),
  spacing: authoredNames('mao-space', tokens.spacing),
  radii: authoredNames('mao-radius', tokens.radii),
  fonts: authoredNames('mao-font', tokens.fonts),
  fontSizes: authoredNames('mao-text', tokens.fontSizes),
  fontWeights: authoredNames('mao-weight', tokens.fontWeights),
  lineHeights: authoredNames('mao-leading', tokens.lineHeights),
  letterSpacings: authoredNames('mao-tracking', tokens.letterSpacings),
  durations: authoredNames('mao-duration', tokens.durations),
  easings: authoredNames('mao-ease', tokens.easings),
  shadows: authoredNames('mao-shadow', tokens.shadows),
  semantic: authoredNames('mao-color', themed.semantic),
  elevation: authoredNames('mao-elevation', themed.elevation),
}

/** Every standard CSS property; the bindings below make colors, spacing, radii, type and shadows token-only. */
const config: CsstypePreset['_config'] = {}

const color = { $tokens: 'semantic' } as const
const space = { $tokens: 'spacing' } as const

/**
 * Always pass the third (`web`) argument: without it `define.preset` types `web` as `undefined`, which
 * `exactOptionalPropertyTypes` refuses in `createCss` and every style then types as `{}` (plans/upstream-issues.md).
 */
export const maocodePreset = define.preset(
  define.theme({ config, tokens: themed }),
  {
    conditions: {
      ...presetConditions,
      ...themeConditions,
      /**
       * Hover tints only where a pointer can hover: a tap on a phone fires `:hover` and the tint stuck until the next
       * tap (plans/17 WB6). Press feedback stays `:active`, which touch has.
       */
      _hover: ['@media (hover: hover)', '&:is(:hover, [data-hover])'],
      _groupHover: ['@media (hover: hover)', '.group:is(:hover, [data-hover]) &'],
      _peerHover: ['@media (hover: hover)', '.peer:is(:hover, [data-hover]) ~ &'],
      /** The phone layout: the sidebar is a drawer and every control is a 44 px target. */
      phone: '@media (max-width: 767px)',
      /** Everything wider than a phone: the sidebar is a column and rows reveal their actions on hover. */
      wide: '@media (min-width: 768px)',
      /** A pointer that cannot hover: hover-revealed controls stay visible. */
      touch: '@media (hover: none)',
    },
    tokenVariables,
    properties: {
      $all: true,
      color,
      backgroundColor: color,
      borderColor: color,
      borderTopColor: color,
      borderBottomColor: color,
      borderLeftColor: color,
      borderRightColor: color,
      outlineColor: color,
      accentColor: color,
      caretColor: color,
      fill: color,
      stroke: color,
      boxShadow: { $tokens: 'elevation' },
      padding: space,
      paddingInline: space,
      paddingBlock: space,
      paddingTop: space,
      paddingRight: space,
      paddingBottom: space,
      paddingLeft: space,
      margin: space,
      marginInline: space,
      marginBlock: space,
      marginTop: space,
      marginRight: space,
      marginBottom: space,
      marginLeft: space,
      gap: space,
      rowGap: space,
      columnGap: space,
      borderRadius: { $tokens: 'radii' },
      fontFamily: { $tokens: 'fonts' },
      fontSize: { $tokens: 'fontSizes' },
      fontWeight: { $tokens: 'fontWeights' },
      lineHeight: { $tokens: 'lineHeights' },
      letterSpacing: { $tokens: 'letterSpacings' },
      transitionDuration: { $tokens: 'durations' },
      transitionTimingFunction: { $tokens: 'easings' },
      animationDuration: { $tokens: 'durations' },
      animationTimingFunction: { $tokens: 'easings' },
    },
  },
  {
    globals: {
      ':root': { colorScheme: 'light dark' },
      // mobile-native baseline: no tap flash, no font inflation, no pull-to-refresh hijacking the app's own scrollers.
      html: { height: '100%', WebkitTapHighlightColor: 'transparent', WebkitTextSizeAdjust: '100%', overscrollBehavior: 'none' },
      body: {
        height: '100%',
        margin: 0,
        backgroundColor: 'bg',
        color: 'fg',
        fontFamily: 'sans',
        fontSize: 'base',
        lineHeight: 'base',
        WebkitFontSmoothing: 'antialiased',
      },
      ':focus-visible': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
      'p:empty': { display: 'none' },
      '::selection': { backgroundColor: 'accent-subtle', color: 'fg' },
      // A control's label is not content: no long-press selection, no double-tap zoom delay.
      'button, [role="button"], [role="tab"]': {
        touchAction: 'manipulation',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        transitionProperty: 'background-color, color, border-color, box-shadow, transform, opacity',
        transitionDuration: 'fast',
        transitionTimingFunction: 'out',
      },
      // Press feedback on every button (emil-design-eng): the interface heard the pointer, before the click lands.
      'button:not(:disabled, [aria-disabled="true"]):active': { transform: 'scale(0.98)' },
      // Foldkit Plus tabs read the app's text roles, so an unselected tab keeps 4.5:1 on the dialog in both schemes.
      '[role="tab"]': { color: 'fg-muted' },
      '[role="tab"][aria-selected="true"]': { color: 'fg' },
    },
    keyframes: {
      pulse: { '50%': { opacity: 0.35 } },
      /** Overlays enter with a short fade and a few pixels of rise; never from scale(0). */
      enter: { from: { opacity: 0, transform: 'translateY(4px) scale(0.98)' } },
      fade: { from: { opacity: 0 } },
    },
  },
)
