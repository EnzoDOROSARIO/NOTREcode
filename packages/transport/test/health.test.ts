import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { HealthProof } from '../src/health.ts'

const secret = 'the-password-this-process-minted'
const asked = (nonce: string) => HealthProof.answer(secret, `/health?nonce=${nonce}`)

describe('how a server proves on /health that it holds a secret', () => {
  it.effect('its proof fits this question and this secret only, and does not contain the secret', () =>
    Effect.gen(function* () {
      const [nonce, other] = [yield* HealthProof.nonce, yield* HealthProof.nonce]
      const proof = (yield* asked(nonce)) ?? assert.fail('a nonce is answered')
      assert.isTrue(yield* HealthProof.holds({ secret, nonce, proof }))
      assert.isFalse(yield* HealthProof.holds({ secret, nonce: other, proof }), 'an answer seen earlier fits no other question')
      assert.isFalse(yield* HealthProof.holds({ secret: 'another password', nonce, proof }))
      assert.isFalse(yield* HealthProof.holds({ secret, nonce, proof: '' }))
      assert.notInclude(proof, secret)
    }),
  )

  it.effect('it signs nothing without a well-formed nonce', () =>
    Effect.gen(function* () {
      assert.isUndefined(yield* HealthProof.answer(secret, '/health'))
      assert.isUndefined(yield* asked('short'))
      assert.isUndefined(yield* asked('a'.repeat(129)))
      assert.isUndefined(yield* asked('a%20nonce%20with%20spaces'))
    }),
  )
})
