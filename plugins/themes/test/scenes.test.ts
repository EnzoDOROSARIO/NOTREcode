import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { themeCatalog } from '../src/index.ts'
import { sceneNames, sceneSvg } from '../src/theme/scene.ts'

/** The vendored scenes run as images in the page: each must carry everything it draws and know how to hold still. */
describe('the theme scenes', () => {
  it('draws every scene a theme names', () => {
    const named = themeCatalog.flatMap(theme =>
      [theme.light?.decoration, theme.dark?.decoration].flatMap(decoration =>
        decoration?.module === '@notrecode/themes/theme/scene' ? [decoration.name] : [],
      ),
    )
    expect(named.filter(name => !sceneNames.includes(name))).toEqual([])
    expect(new Set(named).size).toBe(sceneNames.length)
  })

  it.effect('every scene is one self-contained SVG with a resting picture under reduced motion', () =>
    Effect.gen(function* () {
      const wrong = yield* Effect.forEach(sceneNames, name =>
        Effect.promise(() => sceneSvg(name)).pipe(
          Effect.map(svg => {
            if (svg === undefined) return [`${name}: no SVG`]
            return [
              svg.startsWith('<svg') ? '' : `${name}: not an SVG`,
              /<script|javascript:|href="(?!#)|url\((?!#|"#|'#)/iu.test(svg) ? `${name}: references something outside itself` : '',
              /@media\s*\(prefers-reduced-motion:\s*reduce\)/u.test(svg) ? '' : `${name}: no reduced-motion rule to rest on`,
            ].filter(problem => problem !== '')
          }),
        ),
      )
      expect(wrong.flat()).toEqual([])
    }),
  )
})
