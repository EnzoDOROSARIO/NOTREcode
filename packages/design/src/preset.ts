import { define, presetConditions, type CsstypePreset } from 'yumcss/preset'
import { colorTokens, spacingTokens, themeColorPairs } from './tokens.ts'

export { semanticColors, themeNames, type ThemeName } from './tokens.ts'

/**
 * The maocode design system as data: every `css()` call in the web UI is checked against these tokens and conditions.
 * The raw values and the semantic color table live in `tokens.ts`, which has no build-time dependency, so another
 * renderer (the TUI's paint adapter) resolves the same numbers without loading YumCSS. Views use the semantic names,
 * which follow `prefers-color-scheme`. The values and their reasons are in apps/web/DESIGN.md; the Foldkit theme knobs
 * in apps/web/src/web/entry.ts follow the same accent and ramp.
 */
const tokens = define.tokens({
  colors: colorTokens,
  /** An 8 px scale with quarter steps (a 4 px grid); `px` is the hairline, negative steps pull a row into its gutter. */
  spacing: spacingTokens,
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
    semantic: mapRecord(themeColorPairs.default, ([light, dark], name) => ({
      base: light,
      _osDark: dark,
      _dark: dark,
      _warm: themeColorPairs.warm[name][0],
      _warmDark: themeColorPairs.warm[name][1],
      _contrast: themeColorPairs.contrast[name][0],
      _contrastDark: themeColorPairs.contrast[name][1],
    })),
    elevation: {
      raised: elevationPair('shadows.raised-light', 'shadows.raised-dark'),
      popover: elevationPair('shadows.popover-light', 'shadows.popover-dark'),
      palette: elevationPair('shadows.palette-light', 'shadows.palette-dark'),
      control: elevationPair('shadows.control-light', 'shadows.control-dark'),
    },
  },
)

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
      /**
       * A pane is not the viewport: two dock panels of the same app sit side by side in a 1280 px window, and one of
       * them is 360 px wide on a desk. These ask the nearest inline-size container instead of the window (W1).
       */
      paneNarrow: '@container (inline-size < 28rem)',
      paneCompact: '@container (inline-size < 42rem)',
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
      /** A toast rising from the list's bottom edge: it moves sideways, so it cannot land on a control above it. */
      rise: { from: { opacity: 0, transform: 'translateX(8px)' } },
    },
  },
)
