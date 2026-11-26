import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { FileSystem } from 'effect/FileSystem'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { semanticColors, themeNames, type ThemeName } from '../src/preset.ts'

type Scheme = 'light' | 'dark'

const channels = (hex: string): [number, number, number] => {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (match === null) throw new Error(`${hex} is not an opaque #rrggbb color; give the pair a composited value`)
  return [Number.parseInt(match[1] ?? '0', 16), Number.parseInt(match[2] ?? '0', 16), Number.parseInt(match[3] ?? '0', 16)]
}

const luminance = (hex: string) => {
  const [r, g, b] = channels(hex).map(value => {
    const c = value / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0)
}

const contrast = (foreground: string, background: string) => {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a)
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05)
}

const color = (scheme: Scheme, name: string, theme: ThemeName = 'default') => {
  const painted: Readonly<Record<string, string>> = semanticColors.themes[theme][scheme]
  const value = painted[name]
  if (value === undefined) throw new Error(`no semantic color ${name}`)
  return value
}

const surfaces = ['bg', 'bg-sidebar', 'bg-raised', 'bg-muted', 'bg-code']
/** Text roles and the surfaces DESIGN.md puts them on. */
const pairs: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ['fg', surfaces],
  ['fg-muted', surfaces],
  ['fg-subtle', surfaces],
  ['accent-ink', ['bg', 'bg-raised', 'accent-subtle']],
  ['success-ink', ['bg', 'bg-raised', 'success-subtle']],
  ['warning-ink', ['bg', 'bg-raised', 'warning-subtle']],
  ['danger-ink', ['bg', 'bg-raised', 'danger-subtle']],
  ['fg-inverse', ['bg-inverse']],
  ['accent-fg', ['accent']],
]

describe('@maocode/design preset', () => {
  const variants = themeNames.flatMap(theme => (['light', 'dark'] as const).map(scheme => ({ theme, scheme })))

  it('every text role reaches 4.5:1 on each surface it sits on, in every theme, light and dark', () => {
    const low = variants.flatMap(({ theme, scheme }) =>
      pairs.flatMap(([text, backgrounds]) =>
        backgrounds.flatMap(background => {
          const ratio = contrast(color(scheme, text, theme), color(scheme, background, theme))
          return ratio >= 4.5 ? [] : [`${theme} ${scheme} ${text} on ${background}: ${ratio.toFixed(2)}`]
        }),
      ),
    )
    expect(low).toEqual([])
  })

  it('the high-contrast theme keeps 7:1 for body and muted text (WCAG 1.4.6)', () => {
    const low = (['light', 'dark'] as const).flatMap(scheme =>
      ['fg', 'fg-muted', 'fg-subtle'].flatMap(text =>
        surfaces.flatMap(background => {
          const ratio = contrast(color(scheme, text, 'contrast'), color(scheme, background, 'contrast'))
          return ratio >= 7 ? [] : [`${scheme} ${text} on ${background}: ${ratio.toFixed(2)}`]
        }),
      ),
    )
    expect(low).toEqual([])
  })

  it('the focus ring reaches 3:1 against every surface (WCAG 1.4.11), in every theme', () => {
    const low = variants.flatMap(({ theme, scheme }) =>
      surfaces.flatMap(background => {
        const ratio = contrast(color(scheme, 'focus', theme), color(scheme, background, theme))
        return ratio >= 3 ? [] : [`${theme} ${scheme} focus on ${background}: ${ratio.toFixed(2)}`]
      }),
    )
    expect(low).toEqual([])
  })

  it.effect('apps/web/DESIGN.md names the colors the preset paints', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem
      const design = yield* fs.readFileString(new URL('../../../apps/web/DESIGN.md', import.meta.url).pathname)
      const section = design.slice(design.indexOf('## Color'), design.indexOf('## Radius'))
      const mismatches: Array<string> = []
      let checked = 0
      for (const line of section.split('\n')) {
        const cells = line.split('|').map(cell => cell.trim())
        const [, names = '', light = '', dark = ''] = cells
        const tokens = [...names.matchAll(/`([a-z-]+)`/g)].map(match => match[1] ?? '')
        const lights = light.split('/').map(value => value.trim())
        const darks = dark.split('/').map(value => value.trim())
        if (tokens.length === 0 || tokens.length !== lights.length || tokens.length !== darks.length) continue
        tokens.forEach((token, index) => {
          for (const [scheme, documented] of [
            ['light', lights[index] ?? ''],
            ['dark', darks[index] ?? ''],
          ] as const) {
            if (!/^#[0-9a-f]{3,6}$/i.test(documented)) continue
            checked++
            const painted = color(scheme, token)
            const expanded = documented.length === 4 ? `#${Array.from(documented.slice(1), c => c + c).join('')}` : documented
            if (painted?.toLowerCase() !== expanded.toLowerCase()) mismatches.push(`${scheme} ${token}: DESIGN.md ${documented}, preset ${painted}`)
          }
        })
      }
      expect(mismatches).toEqual([])
      // The table was read: a reformatted table that matches nothing must not pass silently.
      expect(checked).toBeGreaterThan(20)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
