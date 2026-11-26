import { describe, expect, it } from '@effect/vitest'
import { opaqueSemanticColorNames, semanticColors, themeNames } from '../src/tokens.ts'

const opaqueHex = /^#[0-9a-f]{6}$/iu

/**
 * The token table is shared by the web preset and other renderers. These checks pin the part a renderer can rely on:
 * a terminal cell needs an opaque color, and the translucent hover and scrim values are the only ones it cannot paint.
 */
describe('@maocode/design tokens', () => {
  it('every terminal-safe semantic color is opaque in every theme and scheme', () => {
    const translucent = themeNames.flatMap(theme =>
      (['light', 'dark'] as const).flatMap(scheme =>
        opaqueSemanticColorNames.flatMap(name => {
          const value = semanticColors.themes[theme][scheme][name]
          return opaqueHex.test(value) ? [] : [`${theme} ${scheme} ${name}: ${value}`]
        }),
      ),
    )
    expect(translucent).toEqual([])
  })

  it('the semantic colors left out of the terminal set are exactly the translucent ones', () => {
    const terminal = new Set<string>(opaqueSemanticColorNames)
    const leftOut = Object.keys(semanticColors.dark)
      .filter(name => !terminal.has(name))
      .sort()
    expect(leftOut).toEqual(['backdrop', 'bg-active', 'bg-hover', 'scrim'])
  })
})
