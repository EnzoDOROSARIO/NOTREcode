import { describe, expect, it } from '@effect/vitest'
import { Schema } from 'effect'
import { emptyLayout, type Layout, Layouts, layoutProblem, type DockSide, ValidLayout as LayoutSchema } from '../src/layout/index.ts'

const valid = (layout: Layout) => {
  expect(layoutProblem(layout)).toBeUndefined()
  expect(Schema.is(LayoutSchema)(layout)).toBe(true)
  return layout
}

/** A threads list in one dock, a thread tab in the tree and focused: the web shell's default arrangement. */
const shell = (side: DockSide) => {
  const withList = valid(Layouts.openPanel(emptyLayout, { kind: 'threads', to: { _tag: 'Dock', side, index: 0 } }))
  return valid(Layouts.openPanel(withList, { kind: 'thread', params: { threadId: 'a' }, to: { _tag: 'Root', edge: 'right' } }))
}

describe('closing the last center panel', () => {
  it('closing the lone center tab focuses the left dock panel', () => {
    const closed = valid(Layouts.closePanel(shell('left'), { panel: 'p2' }))
    expect(Layouts.activePanel(closed)?.id).toBe('p0')
    expect(closed.active).toBe('g1')
  })
})
