import { assert, describe, it } from '@effect/vitest'
import { type EnvelopeHeader } from '../src/contracts.ts'
import { DropCryptoLayer, openEnvelope, seal } from '../src/seal.ts'
import { Effect, Exit } from 'effect'
import { KeyAgreement } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'

const privateKeyOf = (pair: KeyAgreement.KeyPair<KeyAgreement.X25519>) => KeyAgreement.toBytes(pair.privateKey).pipe(Effect.map(Base64Url.encode))
const publicKeyOf = (pair: KeyAgreement.KeyPair<KeyAgreement.X25519>) => KeyAgreement.toBytes(pair.publicKey).pipe(Effect.map(Base64Url.encode))

const keyPair = Effect.gen(function* () {
  const agreement = yield* KeyAgreement.KeyAgreement
  return yield* agreement.generateKeyPair(KeyAgreement.x25519)
}).pipe(Effect.provide(DropCryptoLayer))

const headerOf = (dropId: string, recipient = 'bob', expiresAt = 2_000): EnvelopeHeader => ({ v: 1, dropId, recipient, kind: 'secret', expiresAt })

const reasonOf = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) return assert.fail('expected the envelope operation to fail')
  const failure = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  // SAFETY: `seal`/`openEnvelope` only fail with DropFailure, whose `reason` this helper reports.
  return failure !== undefined && failure._tag === 'Fail' ? String((failure.error as { reason?: string }).reason ?? '') : ''
}

describe('sealing a drop secret', () => {
  it.effect('a secret sealed to the recipient’s key opens only with that private key', () =>
    Effect.gen(function* () {
      const bob = yield* keyPair
      const alice = yield* keyPair
      const header = headerOf('drp_0123456789abcdef')
      const envelope = yield* seal({ recipientKey: yield* publicKeyOf(bob), header, plaintext: new TextEncoder().encode('the passphrase') }).pipe(
        Effect.provide(DropCryptoLayer),
      )
      const opened = yield* openEnvelope({
        privateKey: yield* privateKeyOf(bob),
        envelope,
        expect: { dropId: header.dropId, recipient: header.recipient, expiresAt: header.expiresAt },
      }).pipe(Effect.provide(DropCryptoLayer))
      assert.strictEqual(new TextDecoder().decode(opened), 'the passphrase')
      const wrong = yield* Effect.exit(openEnvelope({ privateKey: yield* privateKeyOf(alice), envelope }).pipe(Effect.provide(DropCryptoLayer)))
      assert.strictEqual(reasonOf(wrong), 'invalid', 'another private key cannot authenticate the envelope')
    }),
  )

  it.effect('a tampered ciphertext or header fails authentication, and the header binds the drop it was sealed for', () =>
    Effect.gen(function* () {
      const bob = yield* keyPair
      const envelope = yield* seal({
        recipientKey: yield* publicKeyOf(bob),
        header: headerOf('drp_0123456789abcdef'),
        plaintext: new TextEncoder().encode('s3cret'),
      }).pipe(Effect.provide(DropCryptoLayer))
      const flipped = { ...envelope, ciphertext: envelope.ciphertext.slice(0, -2) + (envelope.ciphertext.endsWith('AA') ? 'BB' : 'AA') }
      assert.strictEqual(
        reasonOf(yield* Effect.exit(openEnvelope({ privateKey: yield* privateKeyOf(bob), envelope: flipped }).pipe(Effect.provide(DropCryptoLayer)))),
        'invalid',
      )

      const moved = yield* Effect.exit(
        openEnvelope({ privateKey: yield* privateKeyOf(bob), envelope, expect: { dropId: 'drp_fedcba9876543210', recipient: 'bob', expiresAt: 2_000 } }).pipe(
          Effect.provide(DropCryptoLayer),
        ),
      )
      assert.strictEqual(reasonOf(moved), 'invalid', 'the same envelope cannot be replayed onto another drop')

      const anotherRecipient = yield* Effect.exit(
        openEnvelope({ privateKey: yield* privateKeyOf(bob), envelope, expect: { dropId: 'drp_0123456789abcdef', recipient: 'carol', expiresAt: 2_000 } }).pipe(
          Effect.provide(DropCryptoLayer),
        ),
      )
      assert.strictEqual(reasonOf(anotherRecipient), 'invalid', 'the same envelope cannot be replayed onto another recipient')
    }),
  )
})
