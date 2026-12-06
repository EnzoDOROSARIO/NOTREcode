// @vitest-environment happy-dom
import { describe, expect, it } from '@effect/vitest'
import koiPond from '../src/theme/koi-pond.ts'

/**
 * The glass between a picture and the conversation is strongest under the column and fades out toward the sides, so the
 * picture stays crisp at the edges (dshfiles plugin-ui `glassDeclarations`, `GLASS_PLATEAU` 22 %–78 %). A flat sheet
 * dulled the whole picture edge to edge.
 */
describe('a decoration glass', () => {
  it('fades from clear at the edges to the tint between 22 % and 78 % of the width', () => {
    const host = document.createElement('div')
    const stop = koiPond.decorate({ host, name: 'koi-pond', scheme: 'light', moving: false, frameRate: undefined })
    const glass = host.lastElementChild
    expect(glass instanceof HTMLElement ? glass.style.backgroundImage : '').toBe(
      'linear-gradient(90deg, transparent 0%, color-mix(in srgb, #176068 10%, transparent) 22%, color-mix(in srgb, #176068 10%, transparent) 78%, transparent 100%)',
    )
    stop()
    expect(host.childElementCount).toBe(0)
  })
})
