import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { Codecs } from '../src/codecs.ts'
import { defineOperation } from '../src/operation.ts'

const Message = Schema.Struct({ id: Schema.String, at: Schema.DateFromString })
const Other = Schema.Struct({ id: Schema.String, at: Schema.DateFromString })

describe('one codec per Schema', () => {
  it('the same Schema gives the same codec object, a different one gives its own', () => {
    assert.strictEqual(Codecs.json(Message), Codecs.json(Message), 'one codec per Schema identity')
    assert.notStrictEqual(Codecs.json(Message), Codecs.json(Other), 'two Schemas keep two codecs')
  })

  it('two operations declaring the same Schema share the codec, so a value decodes identically either way', () => {
    const first = defineOperation({ id: 'test.first', kind: 'query', input: Message, output: Message })
    const second = defineOperation({ id: 'test.second', kind: 'query', input: Message, output: Message })
    assert.strictEqual(Codecs.json(first.output), Codecs.json(second.output))
    assert.deepStrictEqual(Codecs.json(first.output), Codecs.json(second.output))
  })

  it.effect('the shared codec still speaks the operation Schema: a Date crosses as its ISO string and comes back typed', () =>
    Effect.gen(function* () {
      const encoded = yield* Schema.encodeUnknownEffect(Codecs.json(Message))({ id: 'm1', at: new Date('2026-11-29T00:00:00.000Z') })
      assert.deepStrictEqual(encoded, { id: 'm1', at: '2026-11-29T00:00:00.000Z' })
      const decoded = yield* Schema.decodeUnknownEffect(Codecs.json(Message))(encoded)
      assert.deepStrictEqual(decoded, { id: 'm1', at: new Date('2026-11-29T00:00:00.000Z') })
    }),
  )
})
