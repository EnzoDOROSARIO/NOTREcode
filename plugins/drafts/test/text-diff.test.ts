import { assert, describe, it } from '@effect/vitest'
import * as Y from 'yjs'
import { textDiff } from '../src/text-diff.ts'

/**
 * An edit of a shared draft travels as the span `textDiff` reports, applied to a Y.Text by UTF-16 offset and sent to the
 * other replica as binary updates. An emoji is two UTF-16 units, so a boundary placed between its surrogates hands one
 * replica half a code point: the encoder writes U+FFFD and the two replicas disagree about the body for good. Every
 * boundary stays on a code point; the offsets returned are still the UTF-16 ones Y.Text takes.
 */

const textName = 'text'

/**
 * One edit on one replica, its updates encoded and applied to a second replica that already holds the same state — what a
 * person typing in one place and another person holding the same draft see.
 */
const replicate = (before: string, after: string) => {
  const typing = new Y.Doc()
  typing.getText(textName).insert(0, before)
  const peer = new Y.Doc()
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(typing))
  const updates: Array<Uint8Array> = []
  typing.on('update', (update: Uint8Array) => updates.push(update))
  const diff = textDiff(before, after)
  typing.transact(() => {
    if (diff.remove > 0) typing.getText(textName).delete(diff.index, diff.remove)
    if (diff.insert !== '') typing.getText(textName).insert(diff.index, diff.insert)
  })
  for (const update of updates) Y.applyUpdate(peer, update)
  const result = { editing: typing.getText(textName).toString(), peer: peer.getText(textName).toString() }
  typing.destroy()
  peer.destroy()
  return result
}

describe('textDiff', () => {
  // 😀 (U+D83D U+DE00) shares its high surrogate with 😁 (U+D83D U+DE01) and its low one with 🈀 (U+D83C U+DE00), so
  // replacing it stops the prefix or the suffix scan between the two units of the emoji being replaced.
  const cases: ReadonlyArray<{ readonly name: string, readonly before: string, readonly after: string }> = [
    { name: 'replaces an emoji whose successor repeats its high surrogate', before: 'A😀Z', after: 'A😁Z' },
    { name: 'replaces an emoji whose successor repeats its low surrogate', before: 'A😀Z', after: 'A\u{1F200}Z' },
  ]

  for (const { name, before, after } of cases) {
    it(`${name}: both replicas read the same text`, () => {
      const { editing, peer } = replicate(before, after)
      assert.strictEqual(editing, after, 'the replica that typed reads what was typed')
      assert.strictEqual(peer, after, 'the replica that received the update reads the same text')
    })
  }
})
