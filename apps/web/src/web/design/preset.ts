import { define, presetConditions, type CsstypePreset } from 'yumcss/preset'

/**
 * The maocode design system as data: every `css()` call in the web UI is checked against these tokens and conditions.
 * Raw values live here only; views use the semantic names, which follow `prefers-color-scheme`. The accent, status
 * tones and focus ring point at the shipped Foldkit theme (`--fk-*`), so Foldkit Plus widgets and the app share one
 * source for them.
 */
const tokens = define.tokens({
  colors: {
    // Warm neutrals: the light theme.
    '$stone-0': '#ffffff',
    '$stone-25': '#fbfbfa',
    '$stone-50': '#f4f4f2',
    '$stone-60': '#f4f4f1',
    '$stone-100': '#eeeeeb',
    '$stone-150': '#e6e6e2',
    '$stone-200': '#d6d6d1',
    '$stone-500': '#98989e',
    '$stone-600': '#66666c',
    '$stone-900': '#1c1c1e',
    // Cool neutrals: the dark theme.
    '$ink-50': '#ececee',
    '$ink-400': '#a0a0a8',
    '$ink-600': '#6f6f77',
    '$ink-750': '#414147',
    '$ink-800': '#303034',
    '$ink-830': '#2b2b2f',
    '$ink-850': '#232326',
    '$ink-880': '#1f1f22',
    '$ink-900': '#19191b',
    '$ink-950': '#151517',
    '$shade-hover': 'rgb(0 0 0 / 0.045)',
    '$shade-active': 'rgb(0 0 0 / 0.07)',
    '$light-hover': 'rgb(255 255 255 / 0.06)',
    '$light-active': 'rgb(255 255 255 / 0.09)',
    '$scrim-light': 'rgb(0 0 0 / 0.16)',
    '$scrim-dark': 'rgb(0 0 0 / 0.4)',
    '$scrim-drawer': 'rgb(0 0 0 / 0.32)',
    // The Foldkit theme's one accent and its status tones.
    '$fk-accent': 'var(--fk-accent-default)',
    '$fk-success': 'var(--fk-success-default)',
    '$fk-success-subtle': 'var(--fk-success-subtle)',
    '$fk-success-ink': 'var(--fk-success-ink)',
    '$fk-warning': 'var(--fk-warning-default)',
    '$fk-danger': 'var(--fk-error-default)',
    '$fk-danger-ink': 'var(--fk-error-ink)',
    '$fk-focus': 'var(--fk-outline-focus, var(--fk-accent-default))',
  },
  /** An 8 px scale with quarter steps; `px` is the hairline, negative steps pull a row into its gutter. */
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
    3: '24px',
    4: '32px',
  },
  radii: { px: '1px', xs: '5px', sm: '6px', md: '8px', lg: '12px', xl: '18px', full: '999px', round: '50%' },
  fonts: {
    sans: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif",
    mono: "ui-monospace, 'SF Mono', SFMono-Regular, Menlo, Consolas, monospace",
  },
  fontSizes: {
    '3xs': '11px',
    '2xs': '11.5px',
    xs: '12px',
    sm: '13px',
    md: '14px',
    base: '15px',
    lg: '17px',
    code: '0.86em',
    heading: '1.2em',
  },
  fontWeights: { normal: '400', medium: '500', semibold: '600' },
  lineHeights: { tight: '1.5', code: '1.55', base: '1.6' },
  shadows: {
    'raised-light': '0 1px 2px rgb(0 0 0 / 0.04), 0 6px 20px rgb(0 0 0 / 0.05)',
    'raised-dark': '0 1px 2px rgb(0 0 0 / 0.3), 0 6px 20px rgb(0 0 0 / 0.25)',
    'popover-light': '0 12px 40px rgb(0 0 0 / 0.12)',
    'popover-dark': '0 12px 40px rgb(0 0 0 / 0.45)',
    'palette-light': '0 18px 60px rgb(0 0 0 / 0.18)',
    'palette-dark': '0 18px 60px rgb(0 0 0 / 0.5)',
  },
})

/** Light is the base; dark follows the operating system, like the shipped Foldkit theme. */
const themeConditions = { _osDark: presetConditions._osDark }

const themed = tokens.defineSemanticTokens(
  { base: '', ...themeConditions },
  {
    semantic: {
      bg: { base: 'colors.$stone-25', _osDark: 'colors.$ink-900' },
      'bg-sidebar': { base: 'colors.$stone-50', _osDark: 'colors.$ink-880' },
      'bg-raised': { base: 'colors.$stone-0', _osDark: 'colors.$ink-850' },
      'bg-muted': { base: 'colors.$stone-100', _osDark: 'colors.$ink-830' },
      'bg-code': { base: 'colors.$stone-60', _osDark: 'colors.$ink-950' },
      'bg-hover': { base: 'colors.$shade-hover', _osDark: 'colors.$light-hover' },
      'bg-active': { base: 'colors.$shade-active', _osDark: 'colors.$light-active' },
      border: { base: 'colors.$stone-150', _osDark: 'colors.$ink-800' },
      'border-strong': { base: 'colors.$stone-200', _osDark: 'colors.$ink-750' },
      fg: { base: 'colors.$stone-900', _osDark: 'colors.$ink-50' },
      'fg-muted': { base: 'colors.$stone-600', _osDark: 'colors.$ink-400' },
      'fg-subtle': { base: 'colors.$stone-500', _osDark: 'colors.$ink-600' },
      backdrop: { base: 'colors.$scrim-light', _osDark: 'colors.$scrim-dark' },
      scrim: { base: 'colors.$scrim-drawer', _osDark: 'colors.$scrim-drawer' },
      accent: { base: 'colors.$fk-accent', _osDark: 'colors.$fk-accent' },
      success: { base: 'colors.$fk-success', _osDark: 'colors.$fk-success' },
      'success-subtle': { base: 'colors.$fk-success-subtle', _osDark: 'colors.$fk-success-subtle' },
      'success-ink': { base: 'colors.$fk-success-ink', _osDark: 'colors.$fk-success-ink' },
      warning: { base: 'colors.$fk-warning', _osDark: 'colors.$fk-warning' },
      danger: { base: 'colors.$fk-danger', _osDark: 'colors.$fk-danger' },
      'danger-ink': { base: 'colors.$fk-danger-ink', _osDark: 'colors.$fk-danger-ink' },
      focus: { base: 'colors.$fk-focus', _osDark: 'colors.$fk-focus' },
    },
    elevation: {
      raised: { base: 'shadows.raised-light', _osDark: 'shadows.raised-dark' },
      popover: { base: 'shadows.popover-light', _osDark: 'shadows.popover-dark' },
      palette: { base: 'shadows.palette-light', _osDark: 'shadows.palette-dark' },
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
    },
  },
  {
    globals: {
      ':root': { colorScheme: 'light dark' },
      html: { height: '100%' },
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
    },
    keyframes: { pulse: { '50%': { opacity: 0.35 } } },
  },
)
