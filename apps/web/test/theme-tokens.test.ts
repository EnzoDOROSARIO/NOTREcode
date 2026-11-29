import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { AppStyle } from 'foldkit-mixins/app'
import { Theme } from 'foldkit-mixins/theme'
import { colorTokens, semanticColors, themeNames, type ThemeName } from '@maocode/design/tokens'
import { foldkitThemes } from '../src/web/foldkit-theme.ts'

/** A color literal: hex, or a functional notation. Both are values, and values live in the preset. */
const rawColor = /#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\(/gi

/**
 * The files that cannot read a stylesheet, and so must write a value. Each one is scanned too: every literal in it has
 * to be a value the preset already paints, so a file here cannot drift from the theme either.
 */
const literalOnly: ReadonlyArray<{ readonly file: string; readonly reason: string }> = [
  { file: 'index.html', reason: 'the browser bar takes its color before any stylesheet parses' },
  { file: 'public/manifest.webmanifest', reason: 'a web app manifest carries colors, not CSS' },
  { file: 'public/sw.js', reason: 'the offline shell is one HTML string served before any stylesheet' },
  { file: 'public/icons/icon.svg', reason: 'a static icon paints its own fills' },
]

/** Every value the preset paints, lower-cased for comparison. */
const presetValues = new Set(Object.values(colorTokens).map(value => value.toLowerCase()))

const literalsIn = (text: string): Array<string> => (text.match(rawColor) ?? []).map(literal => literal.toLowerCase())

type Oklch = { readonly lightness: number; readonly chroma: number; readonly hue: number }

/**
 * sRGB → OKLCH, in the units Foldkit's knobs take: lightness in percent, chroma, hue in degrees. The preset's themes
 * are hex values; the widgets read knobs, so this is the one conversion that lets a test compare the two.
 */
const oklchOf = (hex: string): Oklch => {
  const linear = (channel: number): number => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
  const channel = (offset: number): number => linear(Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
  const red = channel(1)
  const green = channel(3)
  const blue = channel(5)
  const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue)
  const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue)
  const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue)
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  const hue = (Math.atan2(b, a) * (180 / Math.PI) + 360) % 360
  return { lightness: lightness * 100, chroma: Math.hypot(a, b), hue }
}

/** The shortest way round the circle between two hues. */
const hueGap = (left: number, right: number): number => Math.min(Math.abs(left - right), 360 - Math.abs(left - right))

/** The knobs one theme writes, as the browser reads them: `--fk-knob-accent-h` without its prefix. */
const knobsOf = (name: ThemeName) => Theme.variables(foldkitThemes.theme(name))

describe('theme accent tokens', () => {
  it('paints the Foldkit widgets in the accent of every named theme', () => {
    for (const name of themeNames) {
      const knobs = knobsOf(name)
      const light = oklchOf(semanticColors.themes[name].light.accent)
      const dark = oklchOf(semanticColors.themes[name].dark.accent)
      const hue = Number(knobs['accent-h'])
      assert.isBelow(hueGap(hue, light.hue), 5, `${name}: the widget accent is the light accent's hue (${light.hue})`)
      assert.isBelow(hueGap(hue, dark.hue), 5, `${name}: the widget accent is the dark accent's hue (${dark.hue})`)
      // One hue serves both schemes, so it is the mean of the pair; chroma and lightness are each scheme's own.
      assert.closeTo(Number(knobs['accent-c']), light.chroma, 0.005, `${name}: chroma`)
      assert.closeTo(Number(knobs['accent-c-dark']), dark.chroma, 0.005, `${name}: dark chroma`)
      assert.closeTo(Number.parseFloat(knobs['accent-l'] ?? ''), light.lightness, 0.3, `${name}: lightness`)
      assert.closeTo(Number.parseFloat(knobs['accent-l-dark'] ?? ''), dark.lightness, 0.3, `${name}: dark lightness`)
      // The surfaces the widgets draw on are the theme's raised surface: a near-neutral ramp has no visible hue, so
      // only its tint and lightness are compared.
      const lightSurface = oklchOf(semanticColors.themes[name].light['bg-raised'])
      const darkSurface = oklchOf(semanticColors.themes[name].dark['bg-raised'])
      assert.closeTo(Number(knobs['surface-c']), lightSurface.chroma, 0.005, `${name}: surface tint`)
      assert.closeTo(Number(knobs['surface-c-dark']), darkSurface.chroma, 0.005, `${name}: dark surface tint`)
      assert.closeTo(Number.parseFloat(knobs['base-l'] ?? ''), lightSurface.lightness, 0.3, `${name}: surface lightness`)
      assert.closeTo(Number.parseFloat(knobs['base-l-dark'] ?? ''), darkSurface.lightness, 0.3, `${name}: dark surface lightness`)
    }
    // The themes are what the design says they are, not three copies of cobalt.
    assert.isBelow(Number(knobsOf('warm')['accent-h']), 70, 'warm is clay, not cobalt')
    assert.isAbove(Number(knobsOf('warm')['accent-h']), 20, 'warm is clay, not cobalt')
    assert.isBelow(
      Number.parseFloat(knobsOf('contrast')['accent-l'] ?? ''),
      Number.parseFloat(knobsOf('default')['accent-l'] ?? ''),
      'contrast deepens the accent',
    )
    assert.isAbove(Number(knobsOf('warm')['surface-c']), Number(knobsOf('default')['surface-c'] ?? ''), 'warm tints its surfaces with stone')
  })

  it('switches the widgets with the same data-theme the preset reads', () => {
    assert.deepStrictEqual([...foldkitThemes.names], [...themeNames], 'every preset theme has a Foldkit theme')
    assert.strictEqual(foldkitThemes.attribute, 'data-theme', 'the attribute the preset repaints under')
    const sheet = AppStyle.make({ themes: foldkitThemes }).stylesheet
    for (const name of themeNames.filter(name => name !== foldkitThemes.initial)) {
      // An attribute-named theme is one scoped block in the sheet: the widgets beside a view repaint with it.
      assert.include(sheet, `:root[data-theme="${name}"]{--fk-knob-accent-h:${knobsOf(name)['accent-h']}`, `${name} paints the widgets`)
    }
    assert.notInclude(sheet, ':root[data-theme="default"]', "the default theme is the root's own declarations")
  })

  it.layer(NodeServices.layer)(it =>
    it.effect('every color a stylesheet cannot reach is a preset value, and a view has no literal at all', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(import.meta.dirname, '..')
        const reasons = new Map(literalOnly.map(entry => [entry.file, entry.reason]))
        for (const entry of literalOnly) {
          const literals = literalsIn(yield* fs.readFileString(path.join(root, entry.file)))
          assert.isAbove(literals.length, 0, `${entry.file} no longer needs its exemption: drop it from literalOnly`)
          assert.deepStrictEqual(
            literals.filter(literal => !presetValues.has(literal)),
            [],
            `${entry.file} may only name a value the preset paints (${entry.reason})`,
          )
        }
        const views = path.join(root, 'src', 'web')
        const files = (yield* fs.readDirectory(views, { recursive: true }))
          .filter(file => /\.(?:ts|tsx|css|html|svg)$/u.test(file))
          .map(file => path.join(views, file))
          .filter(file => !reasons.has(path.relative(root, file)))
        assert.isAbove(files.length, 5)
        const offenders: Array<string> = []
        for (const file of files) {
          const lines = (yield* fs.readFileString(file)).split('\n')
          lines.forEach((line, index) => {
            if (literalsIn(line).length > 0) offenders.push(`${path.relative(views, file)}:${index + 1}: ${line.trim()}`)
          })
        }
        assert.deepStrictEqual(offenders, [], 'a view names a semantic token: the value belongs to the preset (@maocode/design)')
      }),
    ),
  )
})
