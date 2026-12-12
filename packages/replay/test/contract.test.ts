import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { Codec, ReplayMalformed, type ReplayUnsupported } from '../src/codec.ts'
import { type ReplayManifest, ReplayRecord } from '../src/records.ts'

/**
 * The contract a `.notrereplay` travels as: canonical bytes, and a reader that refuses anything but a whole ordered v1
 * archive. Every refusal below is a case a corrupt, hand-edited or cross-version file can really reach, and each one
 * names its line instead of half-playing.
 */

const manifest = (overrides: Partial<ReplayManifest> = {}): ReplayManifest => ({
  kind: 'manifest',
  formatVersion: 1,
  recordVersion: 1,
  producer: { name: 'test' },
  surface: 'generic',
  idScheme: 'seeded',
  seed: 7,
  wallOriginMillis: 1_760_000_000_000,
  monotonicOriginNanos: 1_000,
  capturePolicy: { version: 1, projectors: [] },
  ...overrides,
})

const call = (seq: number, overrides: Partial<Extract<ReplayRecord, { kind: 'call' }>> = {}): ReplayRecord => ({
  kind: 'call',
  seq,
  offsetNanos: seq * 100,
  source: 'ui',
  call: `call:${seq}`,
  operation: 'threads.list',
  input: { limit: 10 },
  ...overrides,
})

const result = (seq: number, overrides: Partial<Extract<ReplayRecord, { kind: 'result' }>> = {}): ReplayRecord => ({
  kind: 'result',
  seq,
  offsetNanos: seq * 100,
  source: 'operation',
  call: `call:${seq - 1}`,
  output: { threads: [] },
  ...overrides,
})

const footer = (seq: number) => ({ kind: 'footer' as const, status: 'complete' as const, seq, digest: 'f'.repeat(64) })

const archiveWith = (records: ReadonlyArray<ReplayRecord>) => Codec.encodeArchive([manifest(), ...records, footer(records.length)])

/** The malformed shape of a refusal: a version refusal is checked where it is expected, by `_tag`. */
const malformedOf = (error: ReplayMalformed | ReplayUnsupported): ReplayMalformed => {
  assert.strictEqual(error._tag, 'ReplayMalformed', 'a structural defect is a malformed archive')
  return Schema.is(ReplayMalformed)(error) ? error : new ReplayMalformed({ line: 0, reason: 'not malformed', hint: '' })
}

describe('the .notrereplay codec', () => {
  it('encodes the same records to the same bytes twice, so a fixture digest means something', () => {
    const first = archiveWith([call(0), result(1)])
    const second = archiveWith([call(0), result(1)])
    assert.strictEqual(first, second)
    assert.strictEqual(first.split('\n').length, 5)
  })

  it.effect('round-trips an archive: manifest, records and footer come back equal', () =>
    Effect.gen(function* () {
      const encoded = archiveWith([call(0), result(1)])
      const decoded = yield* Codec.decodeArchive(encoded)
      assert.deepStrictEqual(
        decoded.map(line => line.kind),
        ['manifest', 'call', 'result', 'footer'],
      )
      assert.strictEqual(Codec.encodeArchive(decoded), encoded)
    }),
  )

  it('records discriminate on `kind`, the plan vocabulary, never on Effect `_tag`', () => {
    assert.isTrue('kind' in call(0))
    assert.isFalse('_tag' in call(0))
  })

  it.effect('refuses an empty file', () =>
    Effect.gen(function* () {
      const error = malformedOf(yield* Effect.flip(Codec.decodeArchive('')))
      assert.include(error.reason, 'no lines')
    }),
  )

  it.effect('refuses a file whose first line is not a manifest', () =>
    Effect.gen(function* () {
      const error = malformedOf(yield* Effect.flip(Codec.decodeArchive(`${Codec.encodeRecord(call(0))}\n${JSON.stringify(footer(1))}\n`)))
      assert.include(error.reason, 'first line')
    }),
  )

  it.effect('refuses a recording with no footer, which is a truncated or unfinished write', () =>
    Effect.gen(function* () {
      const error = malformedOf(yield* Effect.flip(Codec.decodeArchive(Codec.encodeManifest(manifest()))))
      assert.include(error.reason, 'footer')
    }),
  )

  it.effect('refuses a non-contiguous seq, naming the record that breaks the order', () =>
    Effect.gen(function* () {
      const error = malformedOf(yield* Effect.flip(Codec.decodeArchive(archiveWith([call(0), result(7)]))))
      assert.strictEqual(error.line, 2)
      assert.include(error.reason, 'seq 7')
    }),
  )

  it.effect('refuses a second manifest line', () =>
    Effect.gen(function* () {
      const doubled = `${Codec.encodeManifest(manifest())}\n${Codec.encodeManifest(manifest())}\n${JSON.stringify(footer(0))}\n`
      const error = malformedOf(yield* Effect.flip(Codec.decodeArchive(doubled)))
      assert.include(error.reason, 'second manifest')
    }),
  )

  it.effect('refuses a footer that is not last', () =>
    Effect.gen(function* () {
      const doubled = `${Codec.encodeManifest(manifest())}\n${JSON.stringify(footer(0))}\n${JSON.stringify(footer(0))}\n`
      const error = malformedOf(yield* Effect.flip(Codec.decodeArchive(doubled)))
      assert.include(error.reason, 'footer appears before the last line')
      assert.strictEqual(error.line, 1)
    }),
  )

  it.effect('refuses a line that is not JSON', () =>
    Effect.gen(function* () {
      const error = malformedOf(yield* Effect.flip(Codec.decodeArchive(`${Codec.encodeManifest(manifest())}\nnot json\n`)))
      assert.strictEqual(error.line, 1)
      assert.include(error.reason, 'not JSON')
    }),
  )

  it.effect('refuses an unknown record kind rather than ignoring it', () =>
    Effect.gen(function* () {
      const payload = JSON.stringify({ kind: 'telepathy', seq: 0, offsetNanos: 0, source: 'ui' })
      const error = malformedOf(yield* Effect.flip(Codec.decodeArchive(`${Codec.encodeManifest(manifest())}\n${payload}\n${JSON.stringify(footer(1))}\n`)))
      assert.include(error.reason, 'v1 record schema')
    }),
  )

  it.effect('refuses another container major with a matching-build hint, before the literal decoder sees it', () =>
    Effect.gen(function* () {
      const future = { ...manifest(), formatVersion: 2 }
      const error = yield* Effect.flip(Codec.decodeArchive(`${JSON.stringify(future)}\n${JSON.stringify(footer(0))}\n`))
      assert.strictEqual(error._tag, 'ReplayUnsupported')
      assert.strictEqual(error._tag === 'ReplayUnsupported' ? error.field : undefined, 'formatVersion')
    }),
  )

  it.effect('refuses a newer record schema version', () =>
    Effect.gen(function* () {
      const newer = { ...manifest(), recordVersion: 2 }
      const error = yield* Effect.flip(Codec.decodeArchive(`${JSON.stringify(newer)}\n${JSON.stringify(footer(0))}\n`))
      assert.strictEqual(error._tag, 'ReplayUnsupported')
      assert.strictEqual(error._tag === 'ReplayUnsupported' ? error.field : undefined, 'recordVersion')
    }),
  )
})
