import { assert, describe, it } from '@effect/vitest'
import { makeKernel, type Participant } from '@maocode/kernel'
import { Effect, Option, Schema } from 'effect'
import { ensureExposed } from '../src/exposure.ts'
import { Cursor, decodeClientFrame, decodeServerFrame, encodeServerFrame, Participant as ParticipantSchema } from '../src/protocol.ts'
import { makeFixtures } from './fixtures.ts'

const alice: Participant = { id: 'alice', kind: 'human' }

describe('protocol', () => {
  it.effect('frames round-trip as JSON; a delegated participant keeps its whole chain', () =>
    Effect.gen(function* () {
      const participant: Participant = { id: 'bot:ci', kind: 'bot', installation: 'home', onBehalfOf: alice }
      const generation = { id: 1, identity: 'abc', plugins: [{ id: 'p', version: '1' }], changes: { added: ['p'], removed: [], changed: [] }, diagnostics: [] }
      assert.deepStrictEqual(yield* decodeServerFrame(encodeServerFrame({ _tag: 'Welcome', participant, generation })), {
        _tag: 'Welcome',
        participant,
        generation,
      })
      assert.isTrue(Schema.is(ParticipantSchema)(participant))
      assert.isFalse(Schema.is(ParticipantSchema)({ id: 'x', kind: 'ghost' }))
    }),
  )

  it.effect('an undecodable frame is a SchemaError, not a defect', () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* Effect.flip(decodeClientFrame('{"_tag":"Invoke"}')))._tag, 'SchemaError')
      assert.strictEqual((yield* Effect.flip(decodeClientFrame('not json')))._tag, 'SchemaError')
    }),
  )

  it('cursors: read from an element that has one, written into an object input only', () => {
    assert.strictEqual(Cursor.ofField({ cursor: '7', text: 'x' }), '7')
    assert.isUndefined(Cursor.ofField({ text: 'x' }))
    assert.isUndefined(Cursor.ofField([1, 2]))
    assert.deepStrictEqual(Cursor.withInput({ project: 'p1', cursor: 'old' }, '9'), Option.some({ project: 'p1', cursor: '9' }))
    assert.isTrue(Option.isNone(Cursor.withInput('scalar', '9')))
  })
})

describe('exposure', () => {
  it.effect('a list allows exactly its ids; a predicate sees the operation and participant; unknown ids are denied alike', () =>
    Effect.gen(function* () {
      const fixtures = yield* makeFixtures
      const kernel = yield* makeKernel([fixtures.plugin])
      const check = (exposure: Parameters<typeof ensureExposed>[0]['exposure'], operationId: string) =>
        ensureExposed({ kernel, exposure, operationId, participant: alice }).pipe(Effect.match({ onSuccess: () => 'allowed', onFailure: error => error._tag }))
      assert.strictEqual(yield* check(['test.whoami'], 'test.whoami'), 'allowed')
      assert.strictEqual(yield* check(['test.whoami'], 'secret.read'), 'OperationDenied')
      assert.strictEqual(yield* check([], 'test.whoami'), 'OperationDenied', 'an empty list denies everything')
      const humansQuery = (operation: { readonly kind: string }, participant: Participant) => operation.kind === 'query' && participant.kind === 'human'
      assert.strictEqual(yield* check(humansQuery, 'test.whoami'), 'allowed')
      assert.strictEqual(yield* check(humansQuery, 'log.append'), 'OperationDenied')
      assert.strictEqual(yield* check(humansQuery, 'nope.nope'), 'OperationDenied')
    }),
  )
})
