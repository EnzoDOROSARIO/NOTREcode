import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { boundedOutput } from '../src/bounded-output.ts'

const encoder = new TextEncoder()

const chunksOf = (...parts: ReadonlyArray<string>) => parts.map(part => encoder.encode(part))

describe('boundedOutput and replacement characters', () => {
  it.effect('keeps a replacement character the command printed when the tail is cut', () =>
    Effect.gen(function* () {
      // `x` is dropped; the `U+FFFD` that follows it is the command's own three bytes, not the cut's debris.
      const output = boundedOutput({ maxBytes: 4 })
      const parts = [encoder.encode('x'), encoder.encode('\uFFFDz')]
      assert.strictEqual(output.decode(parts), '… (1 bytes dropped)\n\uFFFDz')
      assert.strictEqual(yield* output.capture(Stream.fromIterable(parts)), '… (1 bytes dropped)\n\uFFFDz')
    }),
  )

  it.effect('cuts mid-character and drops only the split character', () =>
    Effect.gen(function* () {
      // Two bytes of `é` land outside the window: the cut is inside the character, so its byte above the cut starts the
      // tail as a stray continuation byte and is skipped with it.
      const output = boundedOutput({ maxBytes: 2 })
      const parts = chunksOf('aéz')
      assert.strictEqual(output.decode(parts), '… (2 bytes dropped)\nz')
      assert.strictEqual(yield* output.capture(Stream.fromIterable(parts)), '… (2 bytes dropped)\nz')
    }),
  )

  it.effect('reads a printed replacement character whole while the text fits', () =>
    Effect.gen(function* () {
      const output = boundedOutput({ maxBytes: 8 })
      const parts = chunksOf('x\uFFFDz')
      assert.strictEqual(output.decode(parts), 'x\uFFFDz')
      assert.strictEqual(yield* output.capture(Stream.fromIterable(parts)), 'x\uFFFDz')
    }),
  )

  it.effect('skips three stray continuation bytes and decodes the fourth', () =>
    Effect.gen(function* () {
      // Malformed input: no leading byte, so a fourth continuation byte stays and decodes as one `U+FFFD` — the skip is
      // bounded by the longest UTF-8 character, not by "strip every replacement character".
      const output = boundedOutput({ maxBytes: 5 })
      const parts = [new Uint8Array([0x78, 0x80, 0x80, 0x80, 0x80, 0x7a])]
      assert.strictEqual(output.decode(parts), '… (1 bytes dropped)\n\uFFFDz')
      assert.strictEqual(yield* output.capture(Stream.fromIterable(parts)), '… (1 bytes dropped)\n\uFFFDz')
    }),
  )
})
