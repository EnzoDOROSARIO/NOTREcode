import * as NodeServices from '@effect/platform-node/NodeServices'
import { notrecodePreset } from '@notrecode/design/preset'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { createCssExtractionService } from 'yumcss/vite/css-extract'

/**
 * A usage bar in its provider's colour. The atomic stylesheet decides the order of two rules of one weight, not the
 * recipe, so a brand rule that named the brand alone lost to the accent and every bar stayed blue.
 */
describe('a usage bar in a brand colour', () => {
  it.effect('outweighs the accent it replaces, and leaves warning and danger alone', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = '../../../packages/web-plugin/src/meter-bar.ts'
      const source = yield* fs.readFileString(path.resolve(import.meta.dirname, file))
      const extractor = createCssExtractionService({ preset: notrecodePreset, matchers: ['@notrecode/design/css'] })
      const selectors = extractor.extractStyles(source, file, new Set(['css'])).flatMap(style => Object.keys(style))
      const brands = selectors.filter(selector => selector.includes('data-brand'))
      assert.isAbove(brands.length, 0)
      assert.deepStrictEqual(
        brands.filter(selector => !selector.startsWith('&[data-tone="accent"][data-brand=')),
        [],
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
