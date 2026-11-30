import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'

/**
 * What a backup has to survive to be portable: a path whose UTF-8 bytes cross the 100-byte tar name field in the middle
 * of a character. A ustar header holds 100 bytes, so a name that does not fit travels in the GNU long-name entry ahead
 * of it — and a writer that truncated by character count instead of by byte, or that cut the field at a byte inside a
 * sequence, would hand GNU tar and this reader two different names for the same file.
 *
 * The fixtures are synthetic (`home/` plus one repeated character), never a real home: a name here is a number of bytes,
 * not something a person has on disk.
 */

/** `home/` plus `repeat` copies of `character`, whose byte length is what crosses the boundary. */
const name = (character: string, repeat: number) => `home/${character.repeat(repeat)}`

/** 99 bytes: the last name that still fits the header, with room for its terminating zero. */
const fitsExactly = name('ñ', 47)

/** 102 bytes, and byte 99 is the second half of an `ä`: the field ends inside a two-byte sequence. */
const splitsTwoByte = `home/x${'ä'.repeat(48)}`

/** 101 bytes, and byte 99 is the second byte of a `日`: the field ends inside a three-byte sequence. */
const splitsThreeByte = name('日', 32)

/** An ASCII path, exactly 100 bytes, which no longer fits even though every character is one byte wide. */
const asciiAtBoundary = `home/${'a'.repeat(95)}`

const bytesOf = (text: string) => new TextEncoder().encode(text)

/** Bytes that are not text: every value, so a padded or re-encoded payload cannot pass. */
const binary = new Uint8Array(Array.from({ length: 300 }, (_, index) => (index * 37 + 11) % 256))

describe('the names a backup archive carries', () => {
  it.live('places each fixture on the side of the 100-byte name boundary it was chosen for', () =>
    Effect.sync(() => {
      assert.strictEqual(bytesOf(fitsExactly).length, 99, 'the short fixture is the largest name that still fits')
      assert.strictEqual(bytesOf(splitsTwoByte).length, 102)
      assert.strictEqual(bytesOf(splitsThreeByte).length, 101)
      assert.strictEqual(bytesOf(asciiAtBoundary).length, 100)
      // A writer that has no long-name entry keeps 99 bytes of the name and puts the terminating zero at byte 99, so for
      // the multibyte fixtures that prefix is not a whole string. Strict decoding is what says so, so the fixtures
      // cannot drift off the boundary unnoticed.
      const strict = new TextDecoder('utf-8', { fatal: true })
      const whole = (text: string) => {
        try {
          strict.decode(new TextEncoder().encode(text).subarray(0, 99))
          return true
        } catch {
          return false
        }
      }
      assert.isFalse(whole(splitsTwoByte), 'the two-byte fixture is cut inside a character')
      assert.isFalse(whole(splitsThreeByte), 'the three-byte fixture is cut inside a character')
      assert.isTrue(whole(fitsExactly), 'the short fixture is cut at its own end')
      assert.isTrue(whole(asciiAtBoundary), 'the ASCII fixture is cut at its own end')
      // A payload is only a fair test if it is every byte value: 300 samples of a step coprime with 256 cover all of them.
      assert.deepStrictEqual(
        [...new Set(binary)].sort((left, right) => left - right),
        Array.from({ length: 256 }, (_, byte) => byte),
      )
    }),
  )
})
