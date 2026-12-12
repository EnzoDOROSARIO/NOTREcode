import { describe, expect, it } from '@effect/vitest'
import { ThemeColors } from '../src/theme.ts'
import { opaqueSemanticColorNames, semanticColors, themeNames } from '../src/tokens.ts'

const opaqueHex = /^#[0-9a-f]{6}$/iu

/**
 * The token table is shared by the web preset and other renderers. These checks pin the part a renderer can rely on:
 * a terminal cell needs an opaque color, and the translucent hover and backdrop values are the only ones it cannot paint.
 */
describe('@notrecode/design tokens', () => {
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
    expect(leftOut).toEqual(['backdrop', 'bg-active', 'bg-hover'])
  })

  // Owner round 38 item 9: the drop mask read as a grey wall. One backdrop paints every overlay, dialog and drop mask,
  // softer than DSH's own mask (black at 24 % light, 50 % dark).
  it('one backdrop, softer than DSH’s mask, in every theme and in a contributed one', () => {
    const alphaOf = (value: string) => Number(/\/\s*([\d.]+)\)$/u.exec(value)?.[1] ?? Number.NaN)
    const roles = (surface: string, ink: string) => ({
      bg: surface,
      panel: surface,
      raised: surface,
      selected: surface,
      line: surface,
      border: surface,
      borderStrong: surface,
      strong: ink,
      faint: ink,
      muted: ink,
      text: ink,
      accent: '#3b5bd4',
      onAccent: surface,
      success: '#00792f',
      warning: '#805400',
      danger: '#a83634',
      info: '#0068a8',
    })
    const contributed = [
      { scheme: 'light' as const, value: ThemeColors.semantic({ scheme: 'light', roles: roles('#fefcfa', '#1b1a19') }).backdrop },
      { scheme: 'dark' as const, value: ThemeColors.semantic({ scheme: 'dark', roles: roles('#15120f', '#eae7e4') }).backdrop },
    ]
    const painted = [
      ...themeNames.flatMap(theme => (['light', 'dark'] as const).map(scheme => ({ scheme, value: semanticColors.themes[theme][scheme].backdrop }))),
      ...contributed,
    ]
    const tooDark = painted.filter(each => !(alphaOf(each.value) <= (each.scheme === 'light' ? 0.2 : 0.4)))
    expect(tooDark).toEqual([])
  })
})
