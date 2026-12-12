import { notrecodePreset, themeNames } from '@notrecode/design/preset'
import { Schema } from 'effect'
import type { KitToken, KitTokenGroup } from './contracts.ts'

/**
 * The design tokens as the kit lists them, read from the preset itself (Panda Studio reads its config the same way), so
 * the panel shows whatever the design system holds today: a group the preset adds is listed, a renamed token follows.
 * A condition-aware group (semantic colors, elevation) is painted per theme and scheme from its condition names: `base`
 * and `_dark` for the default theme, `_<theme>` and `_<theme>Dark` for a named one.
 */

const Value = Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)])
type Value = typeof Value.Type
const Groups = Schema.Record(Schema.String, Schema.Record(Schema.String, Value))

const groupTitles = new Map<string, string>(
  Object.entries({
    semantic: 'Colors',
    elevation: 'Elevation',
    colors: 'Palette',
    spacing: 'Spacing',
    radii: 'Radii',
    fonts: 'Fonts',
    fontSizes: 'Type scale',
    fontWeights: 'Font weights',
    lineHeights: 'Line heights',
    letterSpacings: 'Letter spacing',
    durations: 'Durations',
    easings: 'Easings',
    shadows: 'Shadows',
  }),
)

/** The semantic layer first (what a view uses), the raw palette last (what it resolves to). */
const groupOrder = [
  'semantic',
  'elevation',
  'radii',
  'spacing',
  'fontSizes',
  'fontWeights',
  'lineHeights',
  'letterSpacings',
  'fonts',
  'shadows',
  'durations',
  'easings',
  'colors',
]

/** The preset's groups as data: its catalog also carries builder methods, which are not tokens. */
const tokens = Schema.decodeUnknownSync(Groups)(Object.fromEntries(Object.entries(notrecodePreset.tokens).filter(([, value]) => typeof value === 'object')))
const variables = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.String)))(notrecodePreset.tokenVariables)

/** `colors.$tone-10` or `shadows.raised-light` → the raw value; a plain value is itself. */
const resolve = (reference: string): string => {
  const dot = reference.indexOf('.')
  if (dot < 0) return reference
  const group = tokens[reference.slice(0, dot)]
  const name = reference.slice(dot + 1)
  const value = group?.[name] ?? group?.[name.replace(/^\$/u, '')]
  return typeof value === 'string' ? value : reference
}

const conditionOf = (theme: string, scheme: 'light' | 'dark') =>
  theme === 'default' ? (scheme === 'light' ? 'base' : '_dark') : scheme === 'light' ? `_${theme}` : `_${theme}Dark`

const paintsOf = (conditions: Readonly<Record<string, string>>) =>
  themeNames.map(theme => {
    const pick = (scheme: 'light' | 'dark') =>
      resolve(conditions[conditionOf(theme, scheme)] ?? conditions[conditionOf('default', scheme)] ?? conditions['base'] ?? '')
    return { theme, light: pick('light'), dark: pick('dark') }
  })

const tokenOf = (group: string, name: string, value: Value): KitToken => {
  const variable = `--${variables[group]?.[name] ?? `notre-${group}-${name}`}`
  if (typeof value === 'string') return { name, variable, value: resolve(value), paints: [] }
  const paints = paintsOf(value)
  return { name, variable, value: paints[0]?.light ?? '', paints }
}

const ordered = (names: ReadonlyArray<string>) => [
  ...groupOrder.filter(name => names.includes(name)),
  ...names.filter(name => !groupOrder.includes(name)).sort(),
]

export const tokenGroups = (): ReadonlyArray<KitTokenGroup> =>
  ordered(Object.keys(tokens)).map(id => ({
    id,
    title: groupTitles.get(id) ?? id,
    tokens: Object.entries(tokens[id] ?? {}).map(([name, value]) => tokenOf(id, name, value)),
  }))

export const kitThemes: ReadonlyArray<string> = themeNames
