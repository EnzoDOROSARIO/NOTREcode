import { assert, describe, it } from '@effect/vitest'
import { Text } from '../src/render/text.ts'
import { type DrawnRow, TranscriptViewport, type ViewportBlock, type ViewportRow } from '../src/app/transcript-viewport.ts'

/** One item's `lines` rows starting at `sourceOffset`, top first; `aliases` are the keys it is drawn under. */
const block = (itemKey: string, sourceOffset: number, lines: number, aliases: ReadonlyArray<string> = []): ViewportBlock => ({
  itemKey,
  aliases,
  sourceOffset,
  selectable: true,
  rows: Array.from({ length: lines }, (_, index) => ({ itemKey, sourceOffset: sourceOffset + index, aliases, selectable: true })),
})

/** Drawn rows as `itemKey@sourceOffset`, `~` marking a row whose item is drawn under an alias. */
const shape = (rows: ReadonlyArray<ViewportRow & { readonly aliases: ReadonlyArray<string> }>) =>
  rows.map(entry => `${entry.itemKey}@${entry.sourceOffset}${entry.aliases.length > 0 ? '~' : ''}`)

const view = (state: ReturnType<typeof TranscriptViewport.make>, height: number, blocks: ReadonlyArray<ViewportBlock>) =>
  shape(TranscriptViewport.visible(state, height, blocks))

describe('tui transcript viewport', () => {
  it('opens on the tail and stays there when content arrives below', () => {
    const thread = [block('a', 0, 3), block('b', 3, 2)]
    const reading = TranscriptViewport.make()
    assert.deepStrictEqual(view(reading, 4, thread), ['a@1', 'a@2', 'b@3', 'b@4'])
    assert.deepStrictEqual(view(reading, 4, [...thread, block('c', 5, 2)]), ['b@3', 'b@4', 'c@5', 'c@6'])
    assert.isTrue(TranscriptViewport.atLatest(reading))
    assert.strictEqual(TranscriptViewport.below(reading, 4, [...thread, block('c', 5, 2)]), 0)
  })

  it('does not move the top row when an anchored reader gets content appended below', () => {
    const thread = [block('a', 0, 3), block('b', 3, 4), block('c', 7, 2)]
    const reading = TranscriptViewport.scroll(TranscriptViewport.make(), 3, -2, thread)
    assert.strictEqual(TranscriptViewport.mode(reading), 'anchored')
    assert.deepStrictEqual(view(reading, 3, thread), ['b@4', 'b@5', 'b@6'])
    const grown = [...thread, block('d', 9, 2), block('e', 11, 5)]
    assert.deepStrictEqual(view(reading, 3, grown), ['b@4', 'b@5', 'b@6'], 'the anchored top row stands still')
    assert.strictEqual(TranscriptViewport.below(reading, 3, grown), 9, 'd, e and the tail of c sit below')
    assert.isFalse(TranscriptViewport.atLatest(reading))
    const latest = TranscriptViewport.latest(reading)
    assert.strictEqual(TranscriptViewport.mode(latest), 'tail')
    assert.deepStrictEqual(view(latest, 3, grown), ['e@13', 'e@14', 'e@15'], 'Jump latest draws the true tail')
  })

  it('keeps the anchor across a rewrap when the reader scrolled down and when the reader sat on the top', () => {
    const narrow = [block('a', 0, 4), block('b', 4, 3), block('c', 7, 2)]
    const wider = [block('a', 0, 2), block('b', 2, 2), block('c', 4, 1)]
    const deeper = TranscriptViewport.scroll(TranscriptViewport.make(), 2, -3, narrow)
    assert.deepStrictEqual(view(deeper, 2, narrow), ['b@4', 'b@5'])
    assert.deepStrictEqual(view(TranscriptViewport.rewrap(deeper, wider), 2, wider), ['b@3', 'c@4'])
    const atTop = TranscriptViewport.scroll(TranscriptViewport.make(), 2, -6, narrow)
    assert.deepStrictEqual(view(atTop, 2, narrow), ['a@1', 'a@2'])
    assert.deepStrictEqual(view(TranscriptViewport.rewrap(atTop, wider), 2, wider), ['a@1', 'b@2'], 'source row a@1 rewraps to the same source row')
  })

  it('moves to the nearest surviving neighbour when the anchored item is deleted', () => {
    const thread = [block('a', 0, 2), block('b', 2, 3), block('c', 5, 2)]
    const gone = [block('a', 0, 2), block('c', 5, 2)]
    const anchored = TranscriptViewport.scroll(TranscriptViewport.make(), 2, -4, thread)
    assert.deepStrictEqual(view(anchored, 2, thread), ['a@1', 'b@2'])
    assert.deepStrictEqual(view(TranscriptViewport.rewrap(anchored, gone), 2, gone), ['a@1', 'c@5'], 'the anchored row was a@1, which survives')
    const onB = TranscriptViewport.scroll(TranscriptViewport.make(), 3, -9, thread)
    assert.deepStrictEqual(view(onB, 2, thread), ['a@0', 'a@1'], 'scrolling past the top stops at the first row')
    const deeper = TranscriptViewport.scroll(TranscriptViewport.make(), 2, -3, thread)
    assert.deepStrictEqual(view(deeper, 2, thread), ['b@2', 'b@3'])
    assert.deepStrictEqual(
      view(TranscriptViewport.rewrap(deeper, gone), 2, gone),
      ['c@5', 'c@6'],
      'the deleted item b falls to the nearest surviving neighbour, c',
    )
  })

  it('follows a live row to its durable aliases while the reader stays put', () => {
    const before = [block('m1', 0, 2), block('live:0', 2, 2, ['run-1:step-1']), block('card', 4, 2)]
    const after = [block('m1', 0, 2), block('m2', 2, 2, ['live:0'])]
    const reading = TranscriptViewport.scroll(TranscriptViewport.make(), 2, -1, before)
    assert.deepStrictEqual(view(reading, 2, before), ['live:0@3~', 'card@4'])
    assert.deepStrictEqual(view(TranscriptViewport.rewrap(reading, after), 2, after), ['m2@2~', 'm2@3~'], 'the live key follows its alias')
  })

  it('bounds scroll deltas and refuses an overscroll past either end', () => {
    const thread = [block('a', 0, 4), block('b', 4, 4)]
    assert.deepStrictEqual(view(TranscriptViewport.scroll(TranscriptViewport.make(), 3, -1_000, thread), 3, thread), ['a@0', 'a@1', 'a@2'])
    const back = TranscriptViewport.scroll(TranscriptViewport.make(), 3, 1_000, thread)
    assert.deepStrictEqual(view(back, 3, thread), ['b@5', 'b@6', 'b@7'])
    assert.strictEqual(TranscriptViewport.below(back, 3, thread), 0)
    assert.isTrue(TranscriptViewport.atLatest(back), 'scrolling past the end is the tail')
    assert.strictEqual(TranscriptViewport.mode(TranscriptViewport.scroll(TranscriptViewport.make(), 3, 0, thread)), 'tail')
  })

  it('clamps a viewport taller than the content, and a zero height draws nothing', () => {
    const thread = [block('a', 0, 2)]
    assert.deepStrictEqual(view(TranscriptViewport.make(), 10, thread), ['a@0', 'a@1'])
    assert.deepStrictEqual(view(TranscriptViewport.make(), 0, thread), [])
    assert.deepStrictEqual(view(TranscriptViewport.make(), 5, []), [])
    assert.strictEqual(TranscriptViewport.total(thread), 2)
  })

  it('picks the row at the anchor source offset, not a row shifted by the wrap above it', () => {
    const lines = ['first line', 'second line that wraps', 'third']
    const rowsAt = (width: number): ReadonlyArray<DrawnRow> =>
      lines.flatMap((line, index) => Text.wrap(line, width).map((_, row) => ({ itemKey: 'a', sourceOffset: index * 100 + row, aliases: [], selectable: true })))
    const wide: ReadonlyArray<ViewportBlock> = [{ itemKey: 'a', aliases: [], sourceOffset: 0, selectable: true, rows: rowsAt(90) }]
    const narrow: ReadonlyArray<ViewportBlock> = [{ itemKey: 'a', aliases: [], sourceOffset: 0, selectable: true, rows: rowsAt(9) }]
    const tail: ViewportBlock = {
      itemKey: 'z',
      aliases: [],
      sourceOffset: 300,
      selectable: true,
      rows: [
        { itemKey: 'z', sourceOffset: 300, aliases: [], selectable: true },
        { itemKey: 'z', sourceOffset: 301, aliases: [], selectable: true },
      ],
    }
    const tallest = [...wide, tail]
    const anchored = TranscriptViewport.scroll(TranscriptViewport.make(), 2, -1, tallest)
    assert.deepStrictEqual(
      TranscriptViewport.visible(anchored, 1, tallest).map(entry => entry.sourceOffset),
      [200],
    )
    assert.deepStrictEqual(
      TranscriptViewport.visible(TranscriptViewport.rewrap(anchored, narrow), 1, narrow).map(entry => entry.sourceOffset),
      [200],
      'source line 2 is still the third line once it wraps to five rows',
    )
  })

  it('hands back the rows its blocks hold, not a copy of each one', () => {
    const thread = [block('a', 0, 2), block('b', 2, 3)]
    const drawn = TranscriptViewport.visible(TranscriptViewport.make(), 2, thread)
    assert.strictEqual(drawn[0], thread[1]?.rows[1], "a drawn row is the block's own row, so a frame allocates none")
    assert.strictEqual(TranscriptViewport.scroll(TranscriptViewport.make(), 2, -1, thread).top, thread[1]?.rows[0], 'so is an anchor')
  })

  it('keeps the selection separate from the scroll mode', () => {
    const thread = [block('a', 0, 2), block('b', 2, 2)]
    const picked = TranscriptViewport.select(TranscriptViewport.make(), 'b')
    assert.strictEqual(TranscriptViewport.selected(picked), 'b')
    assert.strictEqual(TranscriptViewport.mode(picked), 'tail')
    const scrolled = TranscriptViewport.scroll(picked, 2, -1, thread)
    assert.strictEqual(TranscriptViewport.selected(scrolled), 'b')
    assert.strictEqual(TranscriptViewport.mode(scrolled), 'anchored')
    assert.strictEqual(TranscriptViewport.selected(TranscriptViewport.latest(scrolled)), 'b', 'Jump latest keeps the selection')
    assert.isNull(TranscriptViewport.selected(TranscriptViewport.rewrap(picked, [block('a', 0, 2)])), 'a selection whose item is gone is cleared')
  })
})
