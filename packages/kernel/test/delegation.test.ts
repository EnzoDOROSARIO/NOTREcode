import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { delegationChain, maxChainDepth, ParticipantSchema, principalOf } from '../src/delegation.ts'
import { type Participant } from '../src/invocation.ts'

const alice: Participant = { id: 'alice', kind: 'human' }

describe('delegation', () => {
  it('walks the chain from the acting participant to the principal', () => {
    const chain = delegationChain({
      id: 'agent:a',
      kind: 'agent',
      onBehalfOf: { id: 'delegation:t', kind: 'automation', onBehalfOf: alice },
    })
    assert.deepStrictEqual(
      chain.map(hop => hop.id),
      ['agent:a', 'delegation:t', 'alice'],
    )
    assert.strictEqual(principalOf(chain[0] ?? alice).id, 'alice')
  })

  it('stops a runaway chain at the depth bound', () => {
    let deep: Participant = { id: 'hop-0', kind: 'agent' }
    for (let index = 1; index < 20; index += 1) deep = { id: `hop-${index}`, kind: 'agent', onBehalfOf: deep }
    assert.strictEqual(delegationChain(deep).length, maxChainDepth)
  })

  it('round-trips a nested chain through the codec', () => {
    const nested: Participant = {
      id: 'agent:a',
      kind: 'agent',
      installation: 'did:key:local',
      onBehalfOf: { id: 'delegation:t', kind: 'automation', onBehalfOf: alice },
    }
    const encoded = Schema.encodeSync(ParticipantSchema)(nested)
    assert.deepStrictEqual(Schema.decodeUnknownSync(ParticipantSchema)(encoded), nested)
  })
})
