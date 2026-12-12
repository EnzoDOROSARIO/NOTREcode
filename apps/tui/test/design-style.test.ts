import { describe, expect, it } from '@effect/vitest'
import { opaqueSemanticColorNames, semanticColors, themeNames, type OpaqueSemanticColor, type SpacingStep } from '@notrecode/design/tokens'
import { type DesignResolveOptions, resolveDesignStyle } from '../src/render/design-style.ts'
import { type ColorDepth, Colors } from '../src/render/style.ts'

const options = (scheme: 'light' | 'dark', depth: ColorDepth = 'truecolor', theme?: (typeof themeNames)[number]): DesignResolveOptions =>
  theme === undefined ? { scheme, depth } : { scheme, depth, theme }

const expected = (scheme: 'light' | 'dark', name: OpaqueSemanticColor, theme: (typeof themeNames)[number] = 'default') =>
  Colors.rgb(semanticColors.themes[theme][scheme][name])

/** Compare channels by value: `Rgb` is a plain record, but a readable failure matters more than `toEqual`'s output. */
const channelList = (rgb: { readonly r: number; readonly g: number; readonly b: number } | undefined) =>
  rgb === undefined ? 'none' : `${rgb.r},${rgb.g},${rgb.b}`

describe('design tokens as TUI paint styles', () => {
  it('paints every terminal-safe semantic color from the preset, in both schemes', () => {
    const mismatches = (['light', 'dark'] as const).flatMap(scheme =>
      opaqueSemanticColorNames.flatMap(name => {
        const painted = channelList(resolveDesignStyle({ color: name }, options(scheme)).style.fg)
        const token = channelList(expected(scheme, name))
        return painted === token ? [] : [`${scheme} ${name}: style ${painted}, preset ${token}`]
      }),
    )
    expect(mismatches).toEqual([])
  })

  it('reads every built-in theme, not just the default', () => {
    const mismatches = themeNames.flatMap(theme =>
      (['light', 'dark'] as const).flatMap(scheme =>
        opaqueSemanticColorNames.flatMap(name => {
          const painted = channelList(resolveDesignStyle({ color: name }, options(scheme, 'truecolor', theme)).style.fg)
          const token = channelList(expected(scheme, name, theme))
          return painted === token ? [] : [`${theme} ${scheme} ${name}: style ${painted}, preset ${token}`]
        }),
      ),
    )
    expect(mismatches).toEqual([])
  })

  it('a background is the same token, painted as the cell background', () => {
    const resolved = resolveDesignStyle({ backgroundColor: 'bg-raised' }, options('dark'))
    expect(resolved.style.bg).toEqual(expected('dark', 'bg-raised'))
    expect(resolved.style.fg).toBeUndefined()
  })

  it('maps design emphasis to the cell attributes a terminal has', () => {
    const base = options('dark')
    expect(resolveDesignStyle({ fontWeight: 'semibold' }, base).style.bold).toBe(true)
    expect(resolveDesignStyle({ fontWeight: 'medium' }, base).style.bold).toBe(true)
    expect(resolveDesignStyle({}, base).style.bold).toBeUndefined()
    expect(resolveDesignStyle({ fontStyle: 'italic' }, base).style.italic).toBe(true)
    expect(resolveDesignStyle({ fontStyle: 'normal' }, base).style.italic).toBeUndefined()
    expect(resolveDesignStyle({ textDecoration: 'underline' }, base).style.underline).toBe(true)
    expect(resolveDesignStyle({ dim: true }, base).style.dim).toBe(true)
    expect(resolveDesignStyle({ inverse: true }, base).style.inverse).toBe(true)
  })

  it('turns the spacing scale into cells on the 4 px grid the YumCSS terminal backend uses', () => {
    const base = options('dark')
    expect(resolveDesignStyle({ padding: 0.25 }, base).padding).toEqual({ x: 1, y: 1 })
    expect(resolveDesignStyle({ padding: 0.5 }, base).padding).toEqual({ x: 1, y: 1 })
    expect(resolveDesignStyle({ padding: 1 }, base).padding).toEqual({ x: 2, y: 2 })
    expect(resolveDesignStyle({ padding: 1.5 }, base).padding).toEqual({ x: 3, y: 3 })
    expect(resolveDesignStyle({ gap: 2 }, base).gap).toBe(4)
    expect(resolveDesignStyle({ gap: 3 }, base).gap).toBe(6)
    expect(resolveDesignStyle({ padding: '-1' }, base).padding).toEqual({ x: -2, y: -2 })
    expect(resolveDesignStyle({ padding: 'px' }, base).padding).toEqual({ x: 0, y: 0 })
    expect(resolveDesignStyle({}, base).padding).toEqual({ x: 0, y: 0 })
    expect(resolveDesignStyle({}, base).gap).toBe(0)
  })

  it('resolves a border to off, or on with the token as its line color', () => {
    const base = options('dark')
    expect(resolveDesignStyle({}, base).border).toBeNull()
    expect(resolveDesignStyle({ border: false }, base).border).toBeNull()
    expect(resolveDesignStyle({ border: 'focus' }, base).border?.color.fg).toEqual(expected('dark', 'focus'))
    expect(resolveDesignStyle({ border: 'border-strong' }, base).border?.color.fg).toEqual(expected('dark', 'border-strong'))
  })

  it('truecolor paints the token exactly', () => {
    expect(resolveDesignStyle({ color: 'focus' }, options('dark')).style.fg).toEqual(expected('dark', 'focus'))
  })

  it('256-color terminals get the nearest xterm index, idempotently', () => {
    const token = expected('dark', 'focus')
    const snapped = resolveDesignStyle({ color: 'focus' }, options('dark', '256')).style.fg
    expect(snapped).toBeDefined()
    if (snapped === undefined) return
    expect(Colors.to256(snapped)).toBe(Colors.to256(token))
    expect(snapped).toEqual(Colors.from256(Colors.to256(token)))
  })

  it('16-color terminals get the nearest ANSI color', () => {
    const token = expected('dark', 'danger')
    const snapped = resolveDesignStyle({ color: 'danger' }, options('dark', '16')).style.fg
    expect(snapped).toBeDefined()
    if (snapped === undefined) return
    expect(Colors.to16(snapped)).toBe(Colors.to16(token))
    expect(snapped).toEqual(Colors.from16(Colors.to16(token)))
  })

  it('no color drops the colors and keeps the emphasis', () => {
    const resolved = resolveDesignStyle({ color: 'fg', backgroundColor: 'bg', fontWeight: 'semibold' }, options('dark', 'none'))
    expect(resolved.style.fg).toBeUndefined()
    expect(resolved.style.bg).toBeUndefined()
    expect(resolved.style.bold).toBe(true)
  })

  it('pre-snapping is lossless: a 256/16 style writes the bytes of the truecolor one', () => {
    const style = { color: 'focus', backgroundColor: 'bg-raised', fontWeight: 'semibold' } as const
    for (const depth of ['256', '16'] as const)
      expect(Colors.sgr(resolveDesignStyle(style, options('dark', depth)).style, depth)).toBe(
        Colors.sgr(resolveDesignStyle(style, options('dark')).style, depth),
      )
  })

  it('every spacing step converts to whole cells', () => {
    const steps = ['-1.5', '-1', 'px', 0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6] as const satisfies ReadonlyArray<SpacingStep>
    const bad = steps.filter(step => !Number.isFinite(resolveDesignStyle({ padding: step, gap: step }, options('dark')).padding.x))
    expect(bad).toEqual([])
  })
})

/**
 * Compile-time contract: a property or value the cell grid cannot draw is absent from the style vocabulary, so passing
 * it is a type error here (checked by `pnpm run typecheck`) rather than a throw in a user's terminal.
 */
describe('unsupported properties', () => {
  const base = options('dark')

  it('are a type error, not a runtime throw', () => {
    // @ts-expect-error rounded corners have no terminal cell
    void resolveDesignStyle({ borderRadius: 'md' }, base)
    // @ts-expect-error a terminal has no font size ramp
    void resolveDesignStyle({ fontSize: 'sm' }, base)
    // @ts-expect-error the TUI's layout is its own, not a CSS grid
    void resolveDesignStyle({ display: 'grid' }, base)
    // @ts-expect-error the TUI's layout is its own, not a flex row
    void resolveDesignStyle({ flexDirection: 'row' }, base)
    // @ts-expect-error a box shadow has no terminal cell
    void resolveDesignStyle({ boxShadow: 'popover' }, base)
    // @ts-expect-error a translucent token cannot paint an opaque cell
    void resolveDesignStyle({ color: 'bg-hover' }, base)
  })
})

describe('palette tables', () => {
  it('every 256-color index round-trips through its RGB', () => {
    const bad = Array.from({ length: 240 }, (_, offset) => offset + 16).filter(index => Colors.to256(Colors.from256(index)) !== index)
    expect(bad).toEqual([])
  })

  it('every ANSI color round-trips', () => {
    const bad = Array.from({ length: 16 }, (_, index) => index).filter(index => Colors.to16(Colors.from16(index)) !== index)
    expect(bad).toEqual([])
  })
})
