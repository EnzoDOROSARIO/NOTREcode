import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { colorTokens } from '@notrecode/design/tokens'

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

describe('theme color tokens', () => {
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
        assert.deepStrictEqual(offenders, [], 'a view names a semantic token: the value belongs to the preset (@notrecode/design)')
      }),
    ),
  )
})
