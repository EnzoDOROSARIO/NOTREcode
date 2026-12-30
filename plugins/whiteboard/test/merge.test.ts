import { assert, describe, it } from '@effect/vitest'
import type { Schema } from 'effect'
import { mergeShape } from '../src/merge.ts'

const box = (fields: Record<string, Schema.Json> = {}): Schema.Json => ({
  id: 'b1',
  type: 'rectangle',
  x: 0,
  y: 0,
  width: 100,
  height: 70,
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  boundElements: [],
  isDeleted: false,
  version: 3,
  versionNonce: 11,
  updated: 1,
  ...fields,
})
// SAFETY: the checks before the assertion leave only a JSON object.
const field = (value: Schema.Json | undefined, name: string): Schema.Json | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Readonly<Record<string, Schema.Json>>)[name] : undefined

describe('a shape somebody else changed first', () => {
  it('keeps both when they changed different parts: one moved it, the other coloured it', () => {
    const merged = mergeShape({ mine: box({ x: 40, y: 10, version: 4 }), was: box(), kept: box({ strokeColor: '#e03131', version: 4 }) })
    assert.deepStrictEqual([field(merged, 'x'), field(merged, 'y'), field(merged, 'strokeColor')], [40, 10, '#e03131'])
    assert.strictEqual(field(merged, 'version'), 5, 'the editor draws it anew')
  })

  it('a place and a size are one part: moving here and resizing there is the same part', () => {
    assert.isUndefined(mergeShape({ mine: box({ x: 40 }), was: box(), kept: box({ width: 300 }) }))
  })

  it('both changed the colour: the kept one stays', () => {
    assert.isUndefined(mergeShape({ mine: box({ strokeColor: '#2f9e44' }), was: box(), kept: box({ strokeColor: '#e03131' }) }))
  })

  it('tying an arrow here while the other moved it keeps the arrow and the move', () => {
    const merged = mergeShape({
      mine: box({ boundElements: [{ id: 'a1', type: 'arrow' }] }),
      was: box(),
      kept: box({ x: 200 }),
    })
    assert.deepStrictEqual([field(merged, 'x'), field(merged, 'boundElements')], [200, [{ id: 'a1', type: 'arrow' }]])
  })

  it('arrows tied on both sides are joined by id, and one untied on either side goes', () => {
    const merged = mergeShape({
      mine: box({
        boundElements: [
          { id: 'a2', type: 'arrow' },
          { id: 'a3', type: 'arrow' },
        ],
      }),
      was: box({ boundElements: [{ id: 'a2', type: 'arrow' }] }),
      kept: box({ boundElements: [{ id: 't1', type: 'text' }] }),
    })
    assert.deepStrictEqual(field(merged, 'boundElements'), [
      { id: 't1', type: 'text' },
      { id: 'a3', type: 'arrow' },
    ])
  })

  it('a shape removed meanwhile stays removed, and a new shape whose id was taken is not put on it', () => {
    assert.isUndefined(mergeShape({ mine: box({ x: 40 }), was: box(), kept: box({ isDeleted: true }) }))
    assert.isUndefined(mergeShape({ mine: box({ x: 40 }), was: undefined, kept: box() }))
  })

  it('removing here while the other coloured it removes it', () => {
    const merged = mergeShape({ mine: box({ isDeleted: true }), was: box(), kept: box({ strokeColor: '#e03131' }) })
    assert.deepStrictEqual([field(merged, 'isDeleted'), field(merged, 'strokeColor')], [true, '#e03131'])
  })
})
