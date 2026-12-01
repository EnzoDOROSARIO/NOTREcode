import { describe, expect, it } from '@effect/vitest'
import { type Model, TuiModel } from '../src/app/model.ts'
import { KeyHelp } from '../src/app/key-help.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import type { Rect } from '../src/render/screen.ts'

/**
 * The keys page takes the room its page needs: four rows of keys under a full-height rectangle hide the screen they
 * describe and read as an empty panel. A page longer than the terminal still fills it and scrolls, which is what the
 * `←→ page` hint promises.
 */

const model = (width: number, height: number, page: 'current' | 'all'): Model => ({
  ...TuiModel.initial({ width, height, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  focus: 'composer',
  overlay: { _tag: 'Help', page, scroll: 0 },
})

const area = (state: Model): Rect => {
  const hit = view(state, darkTheme).hits.find(entry => entry.target._tag === 'Overlay')
  if (hit === undefined) throw new Error('an open overlay records the rectangle it fills')
  return hit.rect
}

describe('the keys page rectangle', () => {
  it('is as tall as its page, not as tall as the terminal', () => {
    const state = model(100, 30, 'current')
    const rows = KeyHelp.page(state, 'current', 27, 0).rows.length
    expect(rows).toBeLessThan(10)
    expect(area(state).height).toBe(rows + 2)
  })

  it('still fills a terminal too short for the page, which then scrolls', () => {
    expect(area(model(60, 20, 'all')).height).toBe(17)
  })
})
