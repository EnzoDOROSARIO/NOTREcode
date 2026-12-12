import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { sha256, Sha256, sha256Hex } from '../src/sha256.ts'

/**
 * The NIST SHA-256 test vectors (the FIPS 180-4 examples), then the padding boundaries a hand-written implementation
 * gets wrong: 55/56/57/63/64/65-byte messages sit either side of the length field, and a 1,000,000-byte message crosses
 * 15,625 blocks.
 */

const vectors = [
  ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
  [
    'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu',
    'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1',
  ],
] as const

const hex = (bytes: Uint8Array): string => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const encoder = new TextEncoder()

describe('sha256', () => {
  it('matches the NIST vectors', () => {
    for (const [input, expected] of vectors) assert.strictEqual(hex(sha256(encoder.encode(input))), expected, JSON.stringify(input))
  })

  it('matches the one-million-a vector', () => {
    assert.strictEqual(hex(sha256(new Uint8Array(1_000_000).fill(0x61))), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0')
  })

  it.effect('agrees with WebCrypto across every padding boundary', () =>
    Effect.gen(function* () {
      for (const length of [0, 1, 55, 56, 57, 63, 64, 65, 127, 128, 129]) {
        const bytes = new Uint8Array(length).map((_, index) => index % 251)
        const expected = hex(new Uint8Array(yield* Effect.promise(() => crypto.subtle.digest('SHA-256', bytes))))
        assert.strictEqual(hex(sha256(bytes)), expected, `length ${length}`)
      }
    }),
  )

  it('hashes the same at any chunk boundary', () => {
    const bytes = new Uint8Array(1_000_000).map((_, index) => index % 251)
    const expected = hex(sha256(bytes))
    for (const split of [1, 7, 63, 64, 65, 1_000, 65_536, 999_999]) {
      const hasher = Sha256.hasher()
      for (let offset = 0; offset < bytes.length; offset += split) hasher.update(bytes.subarray(offset, offset + split))
      assert.strictEqual(hasher.digestHex(), expected, `chunks of ${split}`)
    }
    // Empty updates are what a read at the end of a file produces.
    const hasher = Sha256.hasher()
    hasher.update(new Uint8Array(0))
    hasher.update(bytes.subarray(0, 200_000))
    hasher.update(new Uint8Array(0))
    hasher.update(bytes.subarray(200_000))
    assert.strictEqual(hasher.digestHex(), expected, 'empty updates change nothing')
    assert.strictEqual(hasher.digestHex(), expected, 'the digest is repeatable')
  })

  it.effect('hashes as lowercase hex with or without WebCrypto', () =>
    Effect.gen(function* () {
      const webcrypto = yield* sha256Hex('notrecode contract fingerprint', crypto.subtle)
      const pure = yield* sha256Hex('notrecode contract fingerprint', undefined)
      assert.strictEqual(pure, webcrypto, 'the fallback hashes exactly what WebCrypto hashes')
      assert.match(pure, /^[0-9a-f]{64}$/u)
    }),
  )
})
