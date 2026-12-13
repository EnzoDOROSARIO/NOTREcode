import { assert, describe, it } from '@effect/vitest'
import { defineOperation } from '@notrecode/kernel/operation'
import { Effect, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { contractManifest } from '../src/index.ts'
import { Bind } from '../src/bind.ts'

class NoteRejected extends Schema.TaggedError<NoteRejected>()('NoteRejected', { reason: Schema.String, hint: Schema.String }) {}

const Tag = Schema.NonEmptyString.annotate({ identifier: 'Tag' })

const create = defineOperation({
  id: 'notes.create',
  kind: 'mutation',
  description: 'Creates a note. Runs only when the user asked.',
  input: Schema.Struct({
    title: Schema.NonEmptyString,
    body: Schema.String,
    tags: Schema.optionalKey(Schema.Array(Tag)),
    pinned: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({ id: Schema.String, words: Schema.Int }),
  error: NoteRejected,
})

const samples = [
  { title: 'ok', body: '' },
  { title: 'ok', body: 'b', tags: ['x'], pinned: true },
  { title: '', body: 'b' },
  { title: 'ok' },
  { title: 'ok', body: 'b', tags: [''] },
  { title: 'ok', body: 'b', tags: [1] },
  'not an object',
]

describe('contract manifest', () => {
  it.effect('fingerprints follow the wire contract, not the identity of the definition', () =>
    Effect.gen(function* () {
      const manifest = yield* contractManifest([create])
      const again = yield* contractManifest([defineOperation({ ...create })])
      assert.strictEqual(again.operations[0]?.fingerprint, manifest.operations[0]?.fingerprint)
      const widened = yield* contractManifest([{ ...create, input: Schema.Struct({ title: Schema.String, body: Schema.String }) }])
      assert.notStrictEqual(widened.operations[0]?.fingerprint, manifest.operations[0]?.fingerprint)
      assert.strictEqual(manifest.encoding, 'effect-canonical-json')
    }).pipe(Effect.provide(Digest.layerWebCrypto)),
  )

  it.effect('a manifest entry, sent back as a plugin operation, validates exactly like the Effect Schema it came from', () =>
    Effect.gen(function* () {
      const contract = (yield* contractManifest([create])).operations[0]
      if (contract === undefined) return assert.fail('no contract')
      const document = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))
      const [rebuilt] = yield* Bind.operations('notes', [
        {
          id: contract.id,
          kind: 'mutation',
          description: 'rebuilt',
          input: document(contract.input),
          output: document(contract.output),
          ...(contract.error === undefined ? {} : { error: document(contract.error) }),
        },
      ])
      if (rebuilt === undefined) return assert.fail('not rebuilt')
      const verdicts = (schema: Schema.Top) =>
        samples.map(value => Schema.decodeUnknownResult(Schema.toCodecJson(Schema.make<Schema.Codec<unknown, unknown>>(schema.ast)))(value)._tag)
      assert.deepStrictEqual(verdicts(rebuilt.input), verdicts(create.input))
      assert.deepStrictEqual(verdicts(create.input), ['Success', 'Success', 'Failure', 'Failure', 'Failure', 'Failure', 'Failure'])
      const error = { _tag: 'NoteRejected', reason: 'spam', hint: 'Remove the spam tag.' }
      assert.strictEqual(
        Schema.decodeUnknownResult(Schema.toCodecJson(Schema.make<Schema.Codec<unknown, unknown>>((rebuilt.error ?? Schema.Never).ast)))(error)._tag,
        'Success',
      )
    }).pipe(Effect.provide(Digest.layerWebCrypto)),
  )
})
