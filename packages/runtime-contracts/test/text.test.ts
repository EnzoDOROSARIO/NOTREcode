import { assert, describe, it } from '@effect/vitest'
import { TextKit } from '../src/text.ts'

const now = Date.UTC(2026, 11, 4, 12, 0, 0)
const minute = 60_000
const day = 24 * 60 * minute

describe('TextKit', () => {
  it('ages a stamp: short in rows, with ago in details, a date after 7 days, unknown when missing', () => {
    const cases: ReadonlyArray<readonly [number | null | undefined, string, string]> = [
      [null, 'unknown', 'unknown'],
      [undefined, 'unknown', 'unknown'],
      [Number.NaN, 'unknown', 'unknown'],
      [now + 5 * minute, 'now', 'just now'],
      [now - 59_000, 'now', 'just now'],
      [now - 5 * minute, '5m', '5m ago'],
      [now - 3 * 60 * minute, '3h', '3h ago'],
      [now - 6 * day, '6d', '6d ago'],
      [now - 7 * day, 'Nov 27', 'Nov 27'],
      [Date.UTC(2025, 10, 22), 'Nov 22, 2025', 'Nov 22, 2025'],
    ]
    for (const [at, row, detail] of cases) {
      assert.strictEqual(TextKit.age({ now, at, style: 'row' }), row, `row ${String(at)}`)
      assert.strictEqual(TextKit.age({ now, at, style: 'detail' }), detail, `detail ${String(at)}`)
    }
  })

  it('writes the absolute moment a tooltip shows', () => {
    assert.strictEqual(TextKit.timestamp({ at: Date.UTC(2026, 10, 22, 14, 5, 9) }), '2026-11-22 14:05 UTC')
    assert.strictEqual(TextKit.timestamp({ at: null }), 'unknown')
  })

  it('counts a noun', () => {
    assert.strictEqual(TextKit.plural({ count: 1, one: 'file' }), '1 file')
    assert.strictEqual(TextKit.plural({ count: 0, one: 'file' }), '0 files')
    assert.strictEqual(TextKit.plural({ count: 2, one: 'process', many: 'processes' }), '2 processes')
  })

  it('writes a duration in one form', () => {
    const cases: ReadonlyArray<readonly [number, string]> = [
      [-5, '0ms'],
      [0.4, '0.4ms'],
      [3.24, '3.2ms'],
      [12.7, '12ms'],
      [850, '850ms'],
      [4_200, '4.2s'],
      [12_400, '12s'],
      [185_000, '3m 05s'],
      [7_800_000, '2h 10m'],
    ]
    for (const [millis, text] of cases) assert.strictEqual(TextKit.duration({ millis }), text, String(millis))
  })

  it('clips to at most max characters, ending in an ellipsis', () => {
    assert.strictEqual(TextKit.clip({ text: 'hello', max: 5 }), 'hello')
    assert.strictEqual(TextKit.clip({ text: 'hello world', max: 6 }), 'hello…')
    assert.strictEqual(TextKit.clip({ text: 'hello', max: 1 }), '…')
    assert.strictEqual(TextKit.clip({ text: 'hello', max: 0 }), '')
  })
})
