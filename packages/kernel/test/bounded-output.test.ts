import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { boundedOutput } from '../src/bounded-output.ts'

const encoder = new TextEncoder()

const chunksOf = (...parts: ReadonlyArray<string>) => parts.map(part => encoder.encode(part))

describe('boundedOutput', () => {
  it.effect('reads a capture whole while it fits', () =>
    Effect.gen(function* () {
      const output = boundedOutput({ maxBytes: 16 })
      const parts = chunksOf('hello ', 'world')
      assert.strictEqual(output.decode(parts), 'hello world')
      assert.strictEqual(yield* output.capture(Stream.fromIterable(parts)), 'hello world')
    }),
  )

  it.effect('keeps the tail and names what it dropped', () =>
    Effect.gen(function* () {
      const output = boundedOutput({ maxBytes: 5 })
      const parts = chunksOf('0123456789')
      assert.strictEqual(output.decode(parts), '… (5 bytes dropped)\n56789')
      assert.strictEqual(yield* output.capture(Stream.fromIterable(parts)), '… (5 bytes dropped)\n56789')
    }),
  )

  it.effect('never starts the kept text on half a character', () =>
    Effect.gen(function* () {
      // Three bytes per `€`: a two byte cut would split the first one, which reads as `U+FFFD` and is dropped instead.
      const output = boundedOutput({ maxBytes: 4 })
      const parts = chunksOf('€€')
      assert.strictEqual(output.decode(parts), '… (2 bytes dropped)\n€')
      assert.strictEqual(yield* output.capture(Stream.fromIterable(parts)), '… (2 bytes dropped)\n€')
    }),
  )

  it.effect('reads the same text from one chunk and from many', () =>
    Effect.gen(function* () {
      const output = boundedOutput({ maxBytes: 6 })
      const many = chunksOf('ab', 'cdef', 'ghij')
      assert.strictEqual(yield* output.capture(Stream.fromIterable(many)), output.decode(many))
      assert.strictEqual(yield* output.capture(Stream.fromIterable(chunksOf('abcdefghij'))), '… (4 bytes dropped)\nefghij')
    }),
  )

  it.effect('reads an empty stream as empty text', () =>
    Effect.gen(function* () {
      const output = boundedOutput({ maxBytes: 1 })
      assert.strictEqual(yield* output.capture(Stream.empty), '')
      assert.strictEqual(output.decode([]), '')
    }),
  )
})
