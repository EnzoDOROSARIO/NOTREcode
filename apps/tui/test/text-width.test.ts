/**
 * `Text.width` against the Unicode 16.0.0 width tables, as data in `fixtures/east-asian-width.ts`: the BMP wide and
 * fullwidth ranges, the combining marks, an emoji presentation selector and ZWJ sequences. The fixture is checked in, so
 * this test never reads the network, and the ranges are the unit a terminal asks about.
 */
import { describe, expect, it } from '@effect/vitest'
import { Text } from '../src/render/text.ts'
import { combiningMarks, wideOrFullwidthBmp } from './fixtures/east-asian-width.ts'

type Ranges = ReadonlyArray<readonly [start: number, end: number]>

const codePoints = (ranges: Ranges): ReadonlyArray<number> =>
  ranges.flatMap(([start, end]) => Array.from({ length: end - start + 1 }, (_, offset) => start + offset))

/** Merges the code points that measured wrong into the ranges a failure prints, so one line names a whole block. */
const merge = (codes: ReadonlyArray<number>): Ranges =>
  codes.reduce<Array<[number, number]>>((ranges, code) => {
    const last = ranges.at(-1)
    if (last !== undefined && last[1] + 1 === code) last[1] = code
    else ranges.push([code, code])
    return ranges
  }, [])

const label = (code: number): string => `U+${code.toString(16).toUpperCase().padStart(4, '0')}`

const labels = (ranges: Ranges): ReadonlyArray<string> => ranges.map(([start, end]) => (start === end ? label(start) : `${label(start)}–${label(end)}`))

/**
 * The BMP ranges Unicode 16 calls wide or fullwidth that `Text.width` still measures as one column: the gap T-TUI2 leaves
 * open, because the table in `src/render/text.ts` carries the CJK blocks and two emoji windows rather than the Unicode
 * data. Every range here is owed; the list may only shrink. Removing an entry is what closing that block looks like, and
 * an entry that appears means the table got narrower.
 */
const stillOneColumn: Ranges = [
  [0x231a, 0x231b],
  [0x2329, 0x232a],
  [0x23e9, 0x23ec],
  [0x23f0, 0x23f0],
  [0x23f3, 0x23f3],
  [0x25fd, 0x25fe],
  [0x2614, 0x2615],
  [0x2630, 0x2637],
  [0x2648, 0x2653],
  [0x267f, 0x267f],
  [0x268a, 0x268f],
  [0x2693, 0x2693],
  [0x26a1, 0x26a1],
  [0x26aa, 0x26ab],
  [0x26bd, 0x26be],
  [0x26c4, 0x26c5],
  [0x26ce, 0x26ce],
  [0x26d4, 0x26d4],
  [0x26ea, 0x26ea],
  [0x26f2, 0x26f3],
  [0x26f5, 0x26f5],
  [0x26fa, 0x26fa],
  [0x26fd, 0x26fd],
  [0x2705, 0x2705],
  [0x270a, 0x270b],
  [0x2728, 0x2728],
  [0x274c, 0x274c],
  [0x274e, 0x274e],
  [0x2753, 0x2755],
  [0x2757, 0x2757],
  [0x2795, 0x2797],
  [0x27b0, 0x27b0],
  [0x27bf, 0x27bf],
  [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50],
  [0x2b55, 0x2b55],
  [0x4dc0, 0x4dff],
  [0xa960, 0xa97c],
  [0xfe10, 0xfe19],
  [0xfe50, 0xfe52],
  [0xfe54, 0xfe66],
  [0xfe68, 0xfe6b],
]

describe('text width against the Unicode tables', () => {
  it('measures every BMP wide or fullwidth code point at two columns', () => {
    const narrow = codePoints(wideOrFullwidthBmp).filter(code => Text.width(String.fromCodePoint(code)) !== 2)

    expect(labels(merge(narrow))).toEqual(labels(stillOneColumn))
  })

  it('gives a combining mark no column of its own', () => {
    // VS16 (U+FE0F) is a variation selector, not a widthless mark: it asks its base for the emoji presentation, covered
    // by the next test.
    const wrong = codePoints(combiningMarks).filter(code => code !== 0xfe0f && Text.width(`a${String.fromCodePoint(code)}`) !== 1)

    expect(labels(merge(wrong))).toEqual([])
  })

  it('gives a mark with no base no column', () => {
    // The U+0300–U+036F block is the branch `graphemeWidth` answers zero for; a mark from another block falls back to one
    // column, the limitation this test does not claim past.
    const wrong = codePoints([[0x0300, 0x036f]]).filter(code => Text.width(String.fromCodePoint(code)) !== 0)

    expect(labels(merge(wrong))).toEqual([])
  })

  it('takes two columns once VS16 asks for the emoji presentation', () => {
    const pairs = ['\u2764', '\u2708', '\u2600'].map(base => [base, `${base}\ufe0f`] as const)
    const wrong = pairs.flatMap(([text, emoji]) => (Text.width(emoji) !== 2 ? [`${JSON.stringify(text)}+VS16 measured ${Text.width(emoji)}`] : []))

    expect(wrong).toEqual([])
    // The selectors are what flips it: the same code point in the text presentation stays narrow.
    expect(pairs.map(([text]) => Text.width(text))).toEqual([1, 1, 1])
  })

  it('measures a ZWJ sequence as the one grapheme a terminal advances', () => {
    const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'
    const sequences = [family, '\u{1f469}\u200d\u{1f680}', '\u{1f3f3}\ufe0f\u200d\u{1f308}']

    expect(sequences.map(sequence => Text.graphemes(sequence).length)).toEqual([1, 1, 1])
    expect(sequences.map(sequence => Text.width(sequence))).toEqual([2, 2, 2])
    expect(Text.width(family)).toBeLessThan(Text.width('\u{1f468}\u{1f469}\u{1f467}'))
  })
})
