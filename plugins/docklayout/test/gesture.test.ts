import { describe, expect, it } from '@effect/vitest'
import { stepGesture } from '../src/gesture.ts'
import { idleGesture } from '../src/gesture-schema.ts'

describe('gesture machine', () => {
  it('ignores a release or a move while idle', () => {
    expect(stepGesture(idleGesture, { type: 'release' })).toBe(idleGesture)
    expect(stepGesture(idleGesture, { type: 'move', x: 1, y: 1, target: null, copy: false })).toBe(idleGesture)
  })

  it('replaces a press whose release was never seen, instead of dragging the old tab', () => {
    const first = stepGesture(idleGesture, { type: 'pressTab', panel: 'p0', x: 0, y: 0 })
    const second = stepGesture(first, { type: 'pressTab', panel: 'p2', x: 300, y: 10 })
    expect(second).toMatchObject({ value: 'pressed', context: { panel: 'p2', startX: 300 } })
    expect(stepGesture(second, { type: 'move', x: 302, y: 11, target: null, copy: false }).value).toBe('pressed')
  })

  it('becomes a drag only past the threshold and ignores another press while dragging', () => {
    const pressed = stepGesture(idleGesture, { type: 'pressTab', panel: 'p0', x: 0, y: 0 })
    const dragging = stepGesture(pressed, { type: 'move', x: 10, y: 0, target: { _tag: 'Root', edge: 'left' }, copy: false })
    expect(dragging).toMatchObject({ value: 'dragging', context: { target: { _tag: 'Root', edge: 'left' } } })
    expect(stepGesture(dragging, { type: 'pressTab', panel: 'p2', x: 0, y: 0 })).toBe(dragging)
    expect(stepGesture(dragging, { type: 'cancel' })).toEqual(idleGesture)
  })
})
