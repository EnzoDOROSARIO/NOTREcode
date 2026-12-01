import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { ReplayLimitExceeded, ReplayWriteFailed, replayLimits, startCapture } from '../src/archive.ts'
import { type ReplayManifest } from '../src/records.ts'
import { Scrub } from '../src/scrub.ts'

/**
 * A capture's refusals cross a process boundary: the CLI records, the web app plays, and an archive's refusal is shown
 * by a surface that never built the error. So each one is a Schema error -- it encodes to its fields, its tag survives
 * a decode, and it carries the one step the user can take instead of only naming the ceiling it hit.
 */

const manifest = (): ReplayManifest => ({
  kind: 'manifest',
  formatVersion: 1,
  recordVersion: 1,
  producer: { name: 'test' },
  surface: 'generic',
  idScheme: 'seeded',
  seed: 1,
  wallOriginMillis: 0,
  monotonicOriginNanos: 0,
  capturePolicy: { version: 1, projectors: [] },
})

describe('replay refusals round-trip through their Schema', () => {
  it('encodes a ReplayLimitExceeded to its fields and decodes it back to the same tag', () => {
    const error = new ReplayLimitExceeded({
      limit: 'bytes',
      detail: 'record 3 would end at 10000001 bytes, over 10000000',
      hint: 'Record fewer or smaller calls, or raise `replay.maxBytes` in the project config.',
    })
    const encoded = Schema.encodeUnknownSync(ReplayLimitExceeded)(error)
    assert.deepStrictEqual(encoded, {
      _tag: 'ReplayLimitExceeded',
      limit: 'bytes',
      detail: 'record 3 would end at 10000001 bytes, over 10000000',
      hint: 'Record fewer or smaller calls, or raise `replay.maxBytes` in the project config.',
    })
    const decoded = Schema.decodeUnknownSync(ReplayLimitExceeded)(encoded)
    assert.strictEqual(decoded._tag, 'ReplayLimitExceeded')
    assert.strictEqual(decoded.limit, 'bytes')
    assert.strictEqual(decoded.hint, error.hint)
  })

  it('encodes a ReplayWriteFailed with the message and the hint a surface prints', () => {
    const error = new ReplayWriteFailed({
      message: 'the manifest could not be encoded: its capture policy holds a value that is not JSON',
      hint: 'Remove the non-JSON value from the projector allowlist, then start the recording again.',
    })
    const encoded = Schema.encodeUnknownSync(ReplayWriteFailed)(error)
    assert.strictEqual(encoded._tag, 'ReplayWriteFailed')
    assert.strictEqual(encoded.message, error.message)
    assert.strictEqual(encoded.hint, error.hint)
    assert.deepStrictEqual(Schema.decodeUnknownSync(ReplayWriteFailed)(encoded), error)
  })

  it.effect('gives every refusal a hint at the site that builds it', () =>
    Effect.gen(function* () {
      const capture = yield* startCapture({ manifest: manifest(), projectors: Scrub.projectors([]) }, { ...replayLimits, maxBytes: 200 })
      const refused = yield* Effect.flip(
        capture.write({ kind: 'call', seq: 0, offsetNanos: 0, source: 'ui', call: 'call:0', operation: 'threads.list', input: { limit: 'x'.repeat(400) } }),
      )
      assert.strictEqual(refused._tag, 'ReplayLimitExceeded')
      assert.isAbove(refused.hint.length, 0)
      const finished = yield* capture.finish({ durationMillis: replayLimits.maxSessionMillis + 1 })
      assert.strictEqual(finished.kind, 'refused')
      if (finished.kind !== 'refused') return
      assert.isAbove(finished.error.hint.length, 0)
    }),
  )
})
