/**
 * Regenerates `plugins/themes/src/catalog.gen.ts` from a dshfiles checkout (MIT, the owner's DSH plugins): the Appearance
 * presets notrecode has no built-in for, Dracula with Alucard, and every gallery theme, each scheme's seventeen colour
 * roles as dshfiles' own generator paints them, with the decoration it draws and where it comes from.
 *
 *   node plugins/themes/scripts/port-dshfiles.ts ~/dev/dshfiles
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path, Schema, Stdio } from 'effect'
const target = new URL('../src/catalog.gen.ts', import.meta.url)

const Roles = Schema.Struct({
  bg: Schema.String,
  panel: Schema.String,
  raised: Schema.String,
  selected: Schema.String,
  line: Schema.String,
  border: Schema.String,
  borderStrong: Schema.String,
  strong: Schema.String,
  faint: Schema.String,
  muted: Schema.String,
  text: Schema.String,
  accent: Schema.String,
  onAccent: Schema.String,
  success: Schema.String,
  warning: Schema.String,
  danger: Schema.String,
  info: Schema.String,
})
const SchemeTheme = Schema.Struct({
  colours: Roles,
  backdrop: Schema.optionalKey(Schema.Struct({ scene: Schema.optionalKey(Schema.String), layers: Schema.optionalKey(Schema.Array(Schema.String)) })),
})
const Definition = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  description: Schema.optionalKey(Schema.String),
  light: Schema.optionalKey(SchemeTheme),
  dark: Schema.optionalKey(SchemeTheme),
})
const Preset = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  description: Schema.String,
  hue: Schema.Number,
  chroma: Schema.Number,
  accentHue: Schema.Number,
  contrast: Schema.Number,
})
const Oklch = Schema.Struct({ l: Schema.Number, c: Schema.Number, h: Schema.Number })
const Trio = Schema.Struct({ fg: Oklch })
const Palette = Schema.Struct({
  neutral: Schema.Array(Oklch),
  accent: Schema.Struct({ fg: Oklch, onSolid: Oklch }),
  success: Trio,
  warning: Trio,
  danger: Trio,
  info: Trio,
})

/** Presets notrecode paints itself: warm stone is `default`; its own `contrast` replaces nothing, so dshfiles' ports too. */
const ownPresets = new Set(['warm-stone', 'dracula'])
const dshfilesCommit = '637e0b4728fa006cab441092d3eb7cf9440ffebb'
const themeExamples = 'anthropics/claude-plugins-official theme-examples @ 893173fb (Apache-2.0, Copyright Anthropic, PBC)'
const koipond = 'Himanshu-Sangshetti/koipond @ c651e3f4 (MIT)'

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const [checkout] = yield* (yield* Stdio.Stdio).args
  if (checkout === undefined) return yield* Effect.fail(new Error('Usage: node plugins/themes/scripts/port-dshfiles.ts <dshfiles checkout>'))
  const theme = (file: string) => Effect.promise(() => import(path.join(path.resolve(checkout), 'plugins/@dshfiles/plugin-ui/src/theme', file)))
  const [gallery, dracula, appearance, palette] = yield* Effect.all([theme('gallery.ts'), theme('dracula.ts'), theme('appearance.ts'), theme('palette.ts')])
  const decodeDefinitions = Schema.decodeUnknownSync(Schema.Array(Definition))
  const presets = Schema.decodeUnknownSync(Schema.Array(Preset))(appearance.THEME_PRESETS)
  const toHex: (colour: typeof Oklch.Type) => string = palette.PaletteMath.toHex
  const generated = (preset: typeof Preset.Type, scheme: 'light' | 'dark'): typeof Roles.Type => {
    const p = Schema.decodeUnknownSync(Palette)(palette.PaletteMath.palette({ ...preset, scheme }))
    const step = (index: number) => toHex(p.neutral[index] ?? p.neutral[0] ?? { l: 0, c: 0, h: 0 })
    return {
      bg: step(0),
      panel: step(1),
      raised: step(2),
      selected: step(3),
      line: step(4),
      border: step(5),
      borderStrong: step(6),
      strong: step(7),
      faint: step(8),
      muted: step(9),
      text: step(10),
      accent: toHex(p.accent.fg),
      onAccent: toHex(p.accent.onSolid),
      success: toHex(p.success.fg),
      warning: toHex(p.warning.fg),
      danger: toHex(p.danger.fg),
      info: toHex(p.info.fg),
    }
  }
  const lower = (roles: typeof Roles.Type) => Object.fromEntries(Object.entries(roles).map(([role, hex]) => [role, hex.toLowerCase()]))
  const presetThemes = presets
    .filter(preset => !ownPresets.has(preset.id))
    .map(preset => ({
      _tag: 'Theme',
      plugin: 'themes',
      id: preset.id === 'high-contrast' ? 'warm-contrast' : preset.id,
      title: preset.id === 'high-contrast' ? 'Warm contrast' : preset.label,
      description: preset.description,
      provenance: { source: `dshfiles plugin-ui theme/appearance.ts preset ${preset.id} @ ${dshfilesCommit.slice(0, 8)}`, license: 'MIT' },
      light: { colors: lower(generated(preset, 'light')) },
      dark: { colors: lower(generated(preset, 'dark')) },
    }))
  // Frame budgets: the WebGL pond at the display's 60 (DSH's sceneFrameRate default), a scene of placed sprites at 30
  // (each CSS step it samples is slow), the night sky's twinkle is compositor opacity, so its cap never binds. Its stars
  // only twinkle in place, so it is not marked as a scene that moves.
  const decorationOf = (definition: typeof Definition.Type, scheme: typeof SchemeTheme.Type) => {
    if (scheme.backdrop?.scene === 'koi-pond') return { module: '@notrecode/themes/theme/koi-pond', name: 'koi-pond', animation: { fps: 60, continuous: true } }
    if (scheme.backdrop?.scene !== undefined)
      return { module: '@notrecode/themes/theme/scene', name: scheme.backdrop.scene, animation: { fps: 60, continuous: true } }
    if (scheme.backdrop?.layers !== undefined)
      return { module: '@notrecode/themes/theme/night-sky', name: definition.id, animation: { fps: 60, continuous: false } }
    return undefined
  }
  const fromDefinition = (definition: typeof Definition.Type, source: string, license: string) => {
    const scheme = (value: typeof SchemeTheme.Type | undefined) => {
      if (value === undefined) return undefined
      const decoration = decorationOf(definition, value)
      return decoration === undefined ? { colors: lower(value.colours) } : { colors: lower(value.colours), decoration }
    }
    // JSON drops an undefined field, so a scheme or description the definition leaves out is absent in the catalog.
    return {
      _tag: 'Theme',
      plugin: 'themes',
      id: definition.id,
      title: definition.label,
      description: definition.description?.slice(0, 200),
      provenance: { source, license },
      light: scheme(definition.light),
      dark: scheme(definition.dark),
    }
  }
  const draculaTheme = fromDefinition(
    decodeDefinitions([dracula.DRACULA_THEME])[0] ?? { id: 'dracula', label: 'Dracula' },
    `https://draculatheme.com/spec (Dracula Classic, Alucard Classic) via dshfiles plugin-ui theme/dracula.ts @ ${dshfilesCommit.slice(0, 8)}`,
    'MIT',
  )
  const galleryThemes = decodeDefinitions(gallery.GALLERY_THEMES).map(definition =>
    fromDefinition(
      definition,
      `dshfiles plugin-ui theme/gallery.ts @ ${dshfilesCommit.slice(0, 8)}; picture: ${definition.id === 'koi-pond' ? koipond : themeExamples}`,
      definition.id === 'koi-pond' ? 'MIT' : 'MIT (colours), Apache-2.0 (picture)',
    ),
  )
  const themes = [...presetThemes, draculaTheme, ...galleryThemes]
  const file = yield* path.fromFileUrl(target)
  yield* fs.writeFileString(
    file,
    [
      `// Generated by plugins/themes/scripts/port-dshfiles.ts from dshfiles @ ${dshfilesCommit} (MIT). Do not edit.`,
      "import type { ThemeContribution } from '@notrecode/runtime-contracts/ui'",
      '',
      `export const themeCatalog = ${JSON.stringify(themes, null, 2)} as const satisfies ReadonlyArray<ThemeContribution>`,
      '',
    ].join('\n'),
  )
  yield* Effect.log(`${themes.length} themes written to ${file}`)
}).pipe(Effect.provide(NodeServices.layer))

NodeRuntime.runMain(program)
