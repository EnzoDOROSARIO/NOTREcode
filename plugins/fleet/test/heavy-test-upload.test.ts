import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { Digest } from 'effect/crypto'
import { TestClock } from 'effect/testing'
import {
  HeavyTestUploads,
  type HeavyTestUploadOptions,
  type HeavyTestUploadsShape,
  heavyTestUploadsLayer,
  maxActiveUploads,
  maxChunkBytes,
  maxTotalBytes,
  maxUploadBytes,
  uploadExpiryMs,
} from '../src/heavy-test-upload.ts'

/** Real files, a real digest, a real random source; the clock stays the test clock. */
const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom)

/** The worker a host verified; the service never reads it from the wire. */
const owner = 'worker-a'
/** A second verified worker: what it asks for is never its own. */
const other = 'worker-b'

/** One file's advertised content: the bytes, the size `begin` advertises, and the sha256 `claim` checks. */
const payload = (text: string) =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest

    const bytes = new TextEncoder().encode(text)
    return { bytes, size: bytes.byteLength, sha256: yield* digest.digestHex(Digest.sha256, bytes) }
  })

/** A fresh staging root under a temp directory: `<base>/uploads`, which the service owns and creates. */
const scratchRoot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const base = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-upload-' })

  return { base, root: path.join(base, 'uploads') }
})

/** Runs `body` against one service generation, which is released with every file it holds when the body ends. */
const withUploads = <A, E, R>(options: HeavyTestUploadOptions, body: (uploads: HeavyTestUploadsShape) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const uploads = yield* HeavyTestUploads
    return yield* body(uploads)
  }).pipe(Effect.provide(heavyTestUploadsLayer(options)))

/** One test on the real filesystem: every service the suite uses is provided here, once. */
const onPlatform = <A, E, R>(self: Effect.Effect<A, E, R>) => self.pipe(Effect.provide(platformLayer))

const refusal = <A, E>(effect: Effect.Effect<A, E>) => Effect.result(effect)

describe('heavy test uploads', () => {
  it.effect('claims an upload that arrived in exact offsets, once, from files only its owner may read', () =>
    onPlatform(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root } = yield* scratchRoot
        const file = yield* payload('{"suite":"heavy","files":12}')
        const claimed = yield* withUploads({ root }, uploads =>
          Effect.gen(function* () {
            yield* TestClock.setTime(1_000)
            const begun = yield* uploads.begin({ owner, size: file.size, sha256: file.sha256 })
            assert.strictEqual(begun.offset, 0, 'a new receipt holds nothing')
            assert.strictEqual(begun.expiresAt, 1_000 + uploadExpiryMs, 'expiry is absolute, fifteen minutes after begin')
            let offset = 0
            for (const chunk of [file.bytes.subarray(0, 5), file.bytes.subarray(5, 9), file.bytes.subarray(9)]) {
              const appended = yield* uploads.append({ owner, receipt: begun.receipt, offset, chunk })
              offset += chunk.byteLength
              assert.strictEqual(appended.offset, offset, 'each append reports the new length')
            }
            const staged = path.join(root, `${begun.receipt}.upload`)
            assert.strictEqual((yield* fs.stat(root)).mode & 0o777, 0o700, 'the staging root is owner-only')
            assert.strictEqual((yield* fs.stat(staged)).mode & 0o777, 0o600, 'staged bytes are owner-readable only')
            const bytes = yield* uploads.claim({ owner, receipt: begun.receipt })
            const second = yield* refusal(uploads.claim({ owner, receipt: begun.receipt }))
            assert.strictEqual(second._tag, 'Failure', 'a receipt is consumed by the claim it served')
            assert.isFalse(yield* fs.exists(staged), 'a claimed upload leaves no file behind')

            return bytes
          }),
        )
        assert.deepStrictEqual(Array.from(claimed), Array.from(file.bytes), 'the bytes come back exactly as they arrived')
      }),
    ),
  )

  it.effect('refuses a foreign owner, a gap in the offset and a chunk over the wire limit, naming each one', () =>
    onPlatform(
      Effect.gen(function* () {
        const { root } = yield* scratchRoot
        const file = yield* payload('abcdefgh')
        yield* withUploads({ root, maxChunkBytes: 4 }, uploads =>
          Effect.gen(function* () {
            const begun = yield* uploads.begin({ owner, size: file.size, sha256: file.sha256 })
            const foreign = yield* refusal(uploads.append({ owner: other, receipt: begun.receipt, offset: 0, chunk: file.bytes.subarray(0, 4) }))
            const stranger = yield* refusal(uploads.claim({ owner: other, receipt: 'ff'.repeat(16) }))
            assert.strictEqual(foreign._tag, 'Failure')
            assert.strictEqual(stranger._tag, 'Failure')
            if (foreign._tag === 'Failure' && stranger._tag === 'Failure') {
              assert.strictEqual(foreign.failure._tag, 'TestUploadUnavailable')
              assert.strictEqual(stranger.failure._tag, 'TestUploadUnavailable')
              assert.strictEqual(
                foreign.failure.message.replace(begun.receipt, '<receipt>'),
                stranger.failure.message.replace('ff'.repeat(16), '<receipt>'),
                'a foreign receipt and one that never existed read the same: no existence hint',
              )
            }
            const gap = yield* refusal(uploads.append({ owner, receipt: begun.receipt, offset: 2, chunk: file.bytes.subarray(0, 2) }))
            assert.strictEqual(gap._tag, 'Failure')
            if (gap._tag === 'Failure' && gap.failure._tag === 'TestUploadRefused') assert.strictEqual(gap.failure.reason, 'offset')
            const wide = yield* refusal(uploads.append({ owner, receipt: begun.receipt, offset: 0, chunk: file.bytes.subarray(0, 5) }))
            assert.strictEqual(wide._tag, 'Failure')
            if (wide._tag === 'Failure' && wide.failure._tag === 'TestUploadRefused') assert.strictEqual(wide.failure.reason, 'chunk')
          }),
        )
      }),
    ),
  )

  it.effect('refuses an early claim and a digest that does not match the advertised sha256', () =>
    onPlatform(
      Effect.gen(function* () {
        const { root } = yield* scratchRoot
        const file = yield* payload('0123456789')
        yield* withUploads({ root }, uploads =>
          Effect.gen(function* () {
            const begun = yield* uploads.begin({ owner, size: file.size, sha256: file.sha256 })
            yield* uploads.append({ owner, receipt: begun.receipt, offset: 0, chunk: file.bytes.subarray(0, 4) })
            const early = yield* refusal(uploads.claim({ owner, receipt: begun.receipt }))
            assert.strictEqual(early._tag, 'Failure')
            if (early._tag === 'Failure' && early.failure._tag === 'TestUploadRefused') assert.strictEqual(early.failure.reason, 'incomplete')

            const wrong = yield* payload('fedcba9876')
            const second = yield* uploads.begin({ owner, size: wrong.size, sha256: wrong.sha256 })
            yield* uploads.append({ owner, receipt: second.receipt, offset: 0, chunk: file.bytes })
            const mismatch = yield* refusal(uploads.claim({ owner, receipt: second.receipt }))
            assert.strictEqual(mismatch._tag, 'Failure')
            if (mismatch._tag === 'Failure' && mismatch.failure._tag === 'TestUploadRefused') assert.strictEqual(mismatch.failure.reason, 'digest')
          }),
        )
      }),
    ),
  )

  it.effect('keeps four uploads of at most 128 MiB and 256 MiB in all, and refuses a fifth, a bigger file or a bad digest', () =>
    onPlatform(
      Effect.gen(function* () {
        const { root } = yield* scratchRoot
        const file = yield* payload('xyz')
        yield* withUploads({ root, maxUploadBytes: 16 }, uploads =>
          Effect.gen(function* () {
            const overFile = yield* refusal(uploads.begin({ owner, size: 17, sha256: file.sha256 }))
            assert.strictEqual(overFile._tag, 'Failure')
            if (overFile._tag === 'Failure' && overFile.failure._tag === 'TestUploadRefused') assert.strictEqual(overFile.failure.reason, 'size')
            const badDigest = yield* refusal(uploads.begin({ owner, size: 1, sha256: 'nope' }))
            assert.strictEqual(badDigest._tag, 'Failure')
            if (badDigest._tag === 'Failure' && badDigest.failure._tag === 'TestUploadRefused') assert.strictEqual(badDigest.failure.reason, 'sha256')

            for (let count = 0; count < maxActiveUploads; count++) yield* uploads.begin({ owner, size: 1, sha256: file.sha256 })
            const crowd = yield* refusal(uploads.begin({ owner, size: 1, sha256: file.sha256 }))
            assert.strictEqual(crowd._tag, 'Failure')
            if (crowd._tag === 'Failure' && crowd.failure._tag === 'TestUploadRefused') assert.strictEqual(crowd.failure.reason, 'active')
          }),
        )
        assert.strictEqual(maxUploadBytes, 128 * 1024 * 1024)
        assert.strictEqual(maxTotalBytes, 256 * 1024 * 1024)
        assert.strictEqual(maxActiveUploads, 4)
        assert.strictEqual(maxChunkBytes, 256 * 1024)
        assert.strictEqual(uploadExpiryMs, 15 * 60 * 1_000)
      }),
    ),
  )

  it.effect('refuses an upload that fills the total reservation, releases it on discard, and never discards a stranger’s', () =>
    onPlatform(
      Effect.gen(function* () {
        const { root } = yield* scratchRoot
        const file = yield* payload('xyz')
        yield* withUploads({ root, maxUploadBytes: 32, maxTotalBytes: 24, maxActiveUploads: 4 }, uploads =>
          Effect.gen(function* () {
            const keep = yield* uploads.begin({ owner, size: 16, sha256: file.sha256 })
            const near = yield* uploads.begin({ owner, size: 8, sha256: file.sha256 })
            const over = yield* refusal(uploads.begin({ owner, size: 1, sha256: file.sha256 }))
            assert.strictEqual(over._tag, 'Failure')
            if (over._tag === 'Failure' && over.failure._tag === 'TestUploadRefused') assert.strictEqual(over.failure.reason, 'bytes')
            yield* uploads.discard({ owner, receipt: near.receipt })
            const again = yield* refusal(uploads.discard({ owner, receipt: near.receipt }))
            assert.strictEqual(again._tag, 'Failure', 'a discarded receipt is gone')
            yield* uploads.begin({ owner, size: 8, sha256: file.sha256 })
            const foreign = yield* refusal(uploads.discard({ owner: other, receipt: keep.receipt }))
            assert.strictEqual(foreign._tag, 'Failure', 'a discard never touches another owner’s upload')
            yield* uploads.discard({ owner, receipt: keep.receipt })
          }),
        )
      }),
    ),
  )

  it.effect('expires one upload at fifteen minutes, freeing its slot, and leaves its younger neighbour claimable', () =>
    onPlatform(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root } = yield* scratchRoot
        const file = yield* payload('neighbour')
        yield* withUploads({ root, maxActiveUploads: 1 }, uploads =>
          Effect.gen(function* () {
            yield* TestClock.setTime(1_000)
            const old = yield* uploads.begin({ owner, size: file.size, sha256: file.sha256 })
            yield* uploads.append({ owner, receipt: old.receipt, offset: 0, chunk: file.bytes })
            yield* TestClock.setTime(1_000 + uploadExpiryMs + 1_000)
            // The slot is free again only because the scoped expiry reclaimed it: this begin needs the one slot there is.
            const young = yield* uploads.begin({ owner, size: file.size, sha256: file.sha256 })
            yield* uploads.append({ owner, receipt: young.receipt, offset: 0, chunk: file.bytes })
            const expired = yield* refusal(uploads.claim({ owner, receipt: old.receipt }))
            assert.strictEqual(expired._tag, 'Failure', 'an upload past its absolute expiry is refused')
            assert.isFalse(yield* fs.exists(path.join(root, `${old.receipt}.upload`)), 'and its staged bytes are gone')
            const kept = yield* uploads.claim({ owner, receipt: young.receipt })
            assert.deepStrictEqual(Array.from(kept), Array.from(file.bytes), 'the neighbour that has not expired is untouched')
          }),
        )
      }),
    ),
  )

  it.effect('lets one of two racing claims win and hands the second the answer a stranger gets', () =>
    onPlatform(
      Effect.gen(function* () {
        const { root } = yield* scratchRoot
        const file = yield* payload('race')
        yield* withUploads({ root }, uploads =>
          Effect.gen(function* () {
            const begun = yield* uploads.begin({ owner, size: file.size, sha256: file.sha256 })
            yield* uploads.append({ owner, receipt: begun.receipt, offset: 0, chunk: file.bytes })
            const raced = yield* Effect.all(
              [refusal(uploads.claim({ owner, receipt: begun.receipt })), refusal(uploads.claim({ owner, receipt: begun.receipt }))],
              { concurrency: 'unbounded' },
            )
            assert.strictEqual(raced.filter(outcome => outcome._tag === 'Success').length, 1, 'exactly one claim consumes the receipt')
            const lost = raced.find(outcome => outcome._tag === 'Failure')
            assert.isDefined(lost)
            if (lost !== undefined && lost._tag === 'Failure') assert.strictEqual(lost.failure._tag, 'TestUploadUnavailable')
          }),
        )
      }),
    ),
  )

  it.effect('drops every file and reservation when the service closes', () =>
    onPlatform(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { base, root } = yield* scratchRoot
        const file = yield* payload('abandoned')
        yield* withUploads({ root }, uploads =>
          Effect.gen(function* () {
            const begun = yield* uploads.begin({ owner, size: file.size, sha256: file.sha256 })
            yield* uploads.append({ owner, receipt: begun.receipt, offset: 0, chunk: file.bytes.subarray(0, 3) })
            assert.isTrue(yield* fs.exists(path.join(root, `${begun.receipt}.upload`)))
          }),
        )
        assert.isFalse(yield* fs.exists(root), 'a closed generation leaves no staging root behind')
        assert.deepStrictEqual(yield* fs.readDirectory(base), [], 'and nothing else under it either')
      }),
    ),
  )
})
