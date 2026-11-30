import { assert, describe, it } from '@effect/vitest'
import type { InputEvent } from '../src/input/keys.ts'
import { makeRawDecoder } from '../src/input/raw.ts'

/**
 * SGR 1006 mouse reports carry the wheel in the low two bits of the button (`64` up, `65` down, `66` left, `67` right)
 * with shift/alt/ctrl in bits 2/3/4, so `b & 1` alone cannot name the direction: `66` and `67` are the side wheel and
 * read as up and down. The vertical terminal has nowhere to scroll sideways, so a side report has no action, while a
 * vertical wheel with modifiers keeps its direction.
 */

const events = (bytes: string): ReadonlyArray<InputEvent> => makeRawDecoder().push(bytes)

const action = (bytes: string) => {
  const [event] = events(bytes)
  return event?._tag === 'Mouse' ? event.action : undefined
}

describe('wheel direction in a raw mouse report', () => {
  it('keeps the vertical wheel: 64 is up, 65 is down', () => {
    assert.strictEqual(action('\u001b[<64;4;5M'), 'wheel-up')
    assert.strictEqual(action('\u001b[<65;4;5M'), 'wheel-down')
  })

  it('ignores the side wheel: 66 and 67 have no action', () => {
    assert.deepStrictEqual(events('\u001b[<66;4;5M'), [], 'wheel-left has no horizontal navigation to run')
    assert.deepStrictEqual(events('\u001b[<67;4;5M'), [], 'wheel-right has no horizontal navigation to run')
    assert.deepStrictEqual(events('\u001b[<66;4;5m'), [], 'and the release form of a side report either')
  })

  it('keeps the direction when a modifier bit rides along', () => {
    assert.strictEqual(action('\u001b[<68;4;5M'), 'wheel-up', 'shift+wheel up (64 | 4)')
    assert.strictEqual(action('\u001b[<69;4;5M'), 'wheel-down', 'shift+wheel down (65 | 4)')
    assert.strictEqual(action('\u001b[<72;4;5M'), 'wheel-up', 'alt+wheel up (64 | 8)')
    assert.strictEqual(action('\u001b[<81;4;5M'), 'wheel-down', 'ctrl+wheel down (65 | 16)')
    assert.deepStrictEqual(events('\u001b[<70;4;5M'), [], 'shift+wheel left (66 | 4) is still sideways')
    assert.deepStrictEqual(events('\u001b[<71;4;5M'), [], 'shift+wheel right (67 | 4) is still sideways')
  })

  it('consumes a split side-wheel report whole, and the next valid event still arrives', () => {
    const decoder = makeRawDecoder()
    assert.deepStrictEqual(decoder.push('\u001b[<66;4;'), [], 'a half report waits for its terminator')
    assert.deepStrictEqual(decoder.push('5M'), [], 'the completed side report is swallowed, not re-read as keys')
    const next = decoder.push('\u001b[<65;4;5M')
    assert.strictEqual(next.length, 1)
    assert.deepStrictEqual(next, [{ _tag: 'Mouse', action: 'wheel-down', x: 3, y: 4 }], 'no bytes leaked into the buffer')
  })

  it('keeps drag, press and release', () => {
    assert.strictEqual(action('\u001b[<32;4;5M'), 'drag')
    assert.strictEqual(action('\u001b[<0;4;5M'), 'press')
    assert.strictEqual(action('\u001b[<0;4;5m'), 'release')
    assert.deepStrictEqual(events('\u001b[<32;4;5M'), [{ _tag: 'Mouse', action: 'drag', x: 3, y: 4 }])
  })

  it('leaves the lone-Escape policy alone', () => {
    assert.deepStrictEqual(events('\u001b'), [{ _tag: 'Key', key: { id: 'escape', text: '' } }])
    assert.deepStrictEqual(events('\u001b\u001b'), [
      { _tag: 'Key', key: { id: 'escape', text: '' } },
      { _tag: 'Key', key: { id: 'escape', text: '' } },
    ])
  })
})
