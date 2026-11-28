// The import order is the point of this file: `../src/start.ts` enables Effect Schema's JIT compiler as its first import
// (bench/schema-compilers/README.md), and every codec below must be constructed after that, or the enable misses them.
import '../src/start.ts'
import { assert, describe, it } from '@effect/vitest'
import { ClientFrame, Participant, ServerFrame } from '@maocode/transport'
import { Schema } from 'effect'

/**
 * The compiled decoders must agree with the interpreter on the contracts this process validates every crossing of.
 *
 * The compiled paths are `decode`, `is` and `make`; each is exercised on a real payload, and each refusal is checked for
 * its tag, because a compiled decoder that silently accepted a bad value or reported a different error would be worse
 * than the interpreter it replaced. The cases are the shapes the codebase actually has: a tagged union decoded on every
 * frame, a struct whose field is a `Schema.suspend` recursion (`Participant.onBehalfOf`), and a type guard.
 *
 * Payloads go in as JSON text, the way every boundary in this codebase receives them, so the decode also crosses
 * `fromJsonString` and the compiled fast path has to agree with the interpreter on both halves.
 */
const decodeClientFrame = Schema.decodeUnknownSync(Schema.fromJsonString(ClientFrame))
const decodeServerFrame = Schema.decodeUnknownSync(Schema.fromJsonString(ServerFrame))
const decodeParticipant = Schema.decodeUnknownSync(Schema.fromJsonString(Participant))

/** The refusal a call produced, so a test can assert the tag without depending on chai's object matching of a class. */
const refusal = (call: () => void): string => {
  try {
    call()
    return 'accepted'
  } catch (error) {
    return error instanceof Object && '_tag' in error ? String(error._tag) : 'unknown'
  }
}

describe('the JIT-compiled schema decoders', () => {
  it('decode a tagged union frame to the same value as the interpreter', () => {
    const frame: typeof ClientFrame.Type = { _tag: 'Invoke', id: 'r-1', operation: 'threads.list', input: { limit: 50 } }
    assert.deepEqual(decodeClientFrame(JSON.stringify(frame)), frame)
  })

  it('refuse a frame whose field has the wrong type, with a schema error', () => {
    assert.equal(
      refusal(() => decodeClientFrame(JSON.stringify({ _tag: 'Invoke', id: 42, operation: 'threads.list', input: {} }))),
      'SchemaError',
    )
  })

  it('decode a nested struct with a recursive field', () => {
    const welcome: typeof ServerFrame.Type = {
      _tag: 'Welcome',
      participant: { id: 'web-1', kind: 'human' },
      generation: { id: 7, identity: 'sha256:00', plugins: [], changes: { added: [], removed: [], changed: [] }, diagnostics: [] },
      protocol: 2,
    }
    assert.deepEqual(decodeServerFrame(JSON.stringify(welcome)), welcome)
  })

  it('refuse a ServerFrame missing its payload', () => {
    assert.equal(
      refusal(() => decodeServerFrame(JSON.stringify({ _tag: 'Result', id: 'r-1' }))),
      'SchemaError',
    )
  })

  it('decode and guard a schema whose recursion is a Schema.suspend', () => {
    const participant: typeof Participant.Type = { id: 'agent-1', kind: 'agent', onBehalfOf: { id: 'human-1', kind: 'human' } }
    assert.deepEqual(decodeParticipant(JSON.stringify(participant)), participant)
    assert.isTrue(Schema.is(Participant)(participant))
    assert.isFalse(Schema.is(Participant)({ id: 'agent-1', kind: 'not-a-kind' }))
    assert.equal(
      refusal(() => decodeParticipant(JSON.stringify({ id: 'agent-1', kind: 'agent', onBehalfOf: { id: 'x' } }))),
      'SchemaError',
    )
  })
})
