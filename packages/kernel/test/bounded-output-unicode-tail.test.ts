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
})
