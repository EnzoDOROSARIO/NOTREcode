import { describe, expect, it } from '@effect/vitest'
import { type Model, TuiModel } from '../src/app/model.ts'
import { KeyHelp } from '../src/app/key-help.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import type { Rect, Screen } from '../src/render/screen.ts'

/**
 * The keys page is the one place a person reads a key they do not know: a sentence the rectangle cuts has to say so, or
 * the page teaches half a rule. Every row ends in the whole sentence or in `…`, at the two sizes a terminal opens at,
 * and the rectangle uses the width a wide terminal gives it instead of a fixed 76 columns.
 */

const model = (width: number, height: number): Model => ({
  ...TuiModel.initial({ width, height, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  focus: 'composer',
  overlay: { _tag: 'Help', page: 'all', scroll: 0 },
})

const screen = (state: Model): Screen => view(state, darkTheme).screen

/** The rectangle the overlay fills, read from the hit it records, as `overlay-backdrop.test.ts` does. */
const area = (state: Model): Rect => {
  const hit = view(state, darkTheme).hits.find(entry => entry.target._tag === 'Overlay')
  if (hit === undefined) throw new Error('an open overlay records the rectangle it fills')
  return hit.rect
}

/** The cells of one drawn row, as the terminal shows them. */
const line = (drawn: Screen, y: number): string => drawn.chars.slice(y * drawn.width, (y + 1) * drawn.width).join('')

describe('the keys page', () => {
  for (const size of [
    { width: 100, height: 30 },
    { width: 120, height: 40 },
  ]) {
    it(`cuts a description with an ellipsis, never mid-word, at ${size.width}x${size.height}`, () => {
      const state = model(size.width, size.height)
      const drawn = screen(state)
      const rect = area(state)
      const entries = KeyHelp.page(state, 'all', rect.height - 2, 0).rows
      const from = rect.x + 2 + KeyHelp.keysWidth
      const to = rect.x + rect.width - 2
      expect(entries.length).toBeGreaterThan(4)
      const cut = entries.flatMap((entry, index) => {
        const shown = line(drawn, rect.y + 1 + index)
          .slice(from, to)
          .trimEnd()
        const whole = entry.what.startsWith(shown) && shown.length >= entry.what.length
        return whole || shown.endsWith('…') ? [] : [{ what: entry.what, shown }]
      })
      expect(cut).toEqual([])
    })
  }

  it('uses the width of a 120-column terminal instead of a fixed 76', () => {
    expect(area(model(120, 40)).width).toBeGreaterThanOrEqual(90)
  })
})
