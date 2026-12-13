import { type EnvelopeHeader, type SealedEnvelope } from './contracts.ts'
import { DropFailure, dropProtocolId } from './contracts.ts'
import { Effect, Layer, Result, Schema } from 'effect'
import { Aead, Kdf, KeyAgreement, SecureRandom } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'

/* oxlint-disable antislop/no-export-bag -- this module is the one sealing seam: the plugin, the D4 CLI and the D6 page share the layer, seal and open. */
/**
 * The sealing primitives, a port of the relay channel's HPKE-shaped base mode (`plugins/relay/src/channel.ts`): an
 * ephemeral X25519 key per drop, HKDF-SHA-256 over the shared secret, AES-256-GCM with the encoded header as additional
 * data. The same code runs in Node, workerd and the browser because every primitive is WebCrypto. A secret is sealed on
 * the sender's client whenever it can, so the server holds an envelope it cannot read; `ref` secrets are sealed here,
 * with the value staying `Redacted` from the runtime's `Secrets` to this function.
 */

/** What every sealing operation needs: all WebCrypto, so one layer serves the server, a worker and a browser. */
export const DropCryptoLayer = Layer.mergeAll(KeyAgreement.layerWebCrypto, Kdf.layerWebCrypto, Aead.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
)

const utf8 = new TextEncoder()

const invalid = (message: string, hint: string) => new DropFailure({ reason: 'invalid', message, hint })

const bytesOf = (text: string): Uint8Array | undefined => {
  const decoded = Base64Url.decode(text)
  return Result.isSuccess(decoded) ? decoded.success : undefined
}

/** Canonical JSON of the header, in field order, exactly as both sides encode it into the AAD. */
const encodeHeader = (header: EnvelopeHeader): Uint8Array =>
  utf8.encode(JSON.stringify({ v: header.v, dropId: header.dropId, recipient: header.recipient, kind: header.kind, expiresAt: header.expiresAt }))

/**
 * The HKDF `info`: the protocol, the drop, its recipient and the recipient's public key. Binding all four means an
 * envelope sealed for one drop or one person derives a different key anywhere else, so a moved ciphertext fails.
 */
const infoOf = (options: { readonly dropId: string; readonly recipient: string; readonly recipientKey: string }): Uint8Array =>
  utf8.encode(`${dropProtocolId}|${options.dropId}|${options.recipient}|${options.recipientKey}`)

const deriveKey = (options: { readonly shared: Uint8Array; readonly salt: Uint8Array; readonly info: Uint8Array }) =>
  Effect.gen(function* () {
    const kdf = yield* Kdf.Kdf
    return yield* kdf
      .derive(Kdf.hkdfSha256, options.shared, { salt: options.salt, info: options.info, length: 32 })
      .pipe(Effect.mapError(() => invalid('the drop key could not be derived', 'Retry; if it keeps failing, check the drop plugin version on both sides.')))
  })

export const seal = (options: {
  readonly recipientKey: string
  readonly header: EnvelopeHeader
  readonly plaintext: Uint8Array
}): Effect.Effect<SealedEnvelope, DropFailure, KeyAgreement.KeyAgreement | Kdf.Kdf | Aead.Aead | SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const recipientRaw = bytesOf(options.recipientKey)
    if (recipientRaw === undefined || recipientRaw.length !== 32)
      return yield* invalid(
        'the recipient key is not a base64url X25519 public key',
        'Ask the recipient to register again (`drop.keys.register` runs when they open notrecode on that device).',
      )
    const agreement = yield* KeyAgreement.KeyAgreement
    const random = yield* SecureRandom.SecureRandom
    const aead = yield* Aead.Aead
    const recipient = yield* KeyAgreement.publicKey(KeyAgreement.x25519, recipientRaw).pipe(
      Effect.mapError(() => invalid('the recipient key is not an X25519 public key', 'Ask the recipient to register again from a device that supports it.')),
    )
    const ephemeral = yield* agreement
      .generateKeyPair(KeyAgreement.x25519)
      .pipe(Effect.mapError(() => invalid('an ephemeral drop key could not be generated', 'Retry; this needs a platform with WebCrypto X25519.')))
    const ephemeralPublic = Base64Url.encode(yield* KeyAgreement.toBytes(ephemeral.publicKey).pipe(Effect.orDie))
    const shared = yield* agreement
      .deriveSharedSecret(ephemeral.privateKey, recipient)
      .pipe(Effect.mapError(() => invalid('the receiver key gives no shared secret', 'Check that the recipient key is an X25519 key, then retry.')))
    const salt = yield* random.randomBytes(32)
    const nonce = yield* random.randomBytes(12)
    const headerBytes = encodeHeader(options.header)
    const key = yield* deriveKey({
      shared,
      salt,
      info: infoOf({ dropId: options.header.dropId, recipient: options.header.recipient, recipientKey: options.recipientKey }),
    })
    const aesKey = yield* Aead.key(Aead.aes256Gcm, key).pipe(Effect.orDie)
    const ciphertext = yield* aead
      .encrypt(aesKey, options.plaintext, { nonce, aad: headerBytes })
      .pipe(Effect.mapError(() => invalid('the drop could not be sealed', 'Retry; if it keeps failing, check the drop plugin version on both sides.')))

    return {
      v: 1,
      ephemeral: ephemeralPublic,
      salt: Base64Url.encode(salt),
      nonce: Base64Url.encode(nonce),
      ciphertext: Base64Url.encode(ciphertext),
      header: Base64Url.encode(headerBytes),
    } satisfies SealedEnvelope
  }).pipe(Effect.withSpan('drop seal'))

/**
 * Opens an envelope with a private key. `expect` is what the caller already knows about the row: the header must match it
 * exactly, so an envelope cannot be replayed onto another drop, recipient, kind or expiry. Wrong key, a tampered header or
 * a tampered ciphertext all fail as `invalid`, and no plaintext leaks into the error.
 */
export const openEnvelope = (options: {
  readonly privateKey: string
  readonly envelope: SealedEnvelope
  readonly expect?: { readonly dropId: string; readonly recipient: string; readonly expiresAt: number } | undefined
}): Effect.Effect<Uint8Array, DropFailure, KeyAgreement.KeyAgreement | Kdf.Kdf | Aead.Aead> =>
  Effect.gen(function* () {
    const privateRaw = bytesOf(options.privateKey)
    if (privateRaw === undefined || privateRaw.length !== 32)
      return yield* invalid(
        'the installation drop key is not base64url X25519',
        'Run `notre doctor`, or clear `DROP_KEY` with `notre secrets remove DROP_KEY` so the next call generates one.',
      )
    const headerBytes = bytesOf(options.envelope.header)
    if (headerBytes === undefined) return yield* invalid('the envelope header is not base64url', 'Ask the sender to send the secret again.')
    const header = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(
        Schema.Struct({ v: Schema.Literal(1), dropId: Schema.String, recipient: Schema.String, kind: Schema.Literal('secret'), expiresAt: Schema.Number }),
      ),
    )(new TextDecoder().decode(headerBytes)).pipe(
      Effect.mapError(() => invalid('the envelope header is unreadable', 'Ask the sender to send the secret again.')),
    )
    const expect = options.expect
    if (expect !== undefined && (header.dropId !== expect.dropId || header.recipient !== expect.recipient || header.expiresAt !== expect.expiresAt))
      return yield* invalid('the envelope belongs to another drop', 'Open the drop it was sent with, or ask the sender to send it again.')
    const ephemeralRaw = bytesOf(options.envelope.ephemeral)
    const salt = bytesOf(options.envelope.salt)
    const nonce = bytesOf(options.envelope.nonce)
    const ciphertext = bytesOf(options.envelope.ciphertext)
    if (ephemeralRaw === undefined || salt === undefined || nonce === undefined || ciphertext === undefined)
      return yield* invalid('the envelope is not base64url', 'Ask the sender to send the secret again.')
    const agreement = yield* KeyAgreement.KeyAgreement
    const aead = yield* Aead.Aead
    const privateKey = yield* KeyAgreement.privateKey(KeyAgreement.x25519, privateRaw).pipe(
      Effect.mapError(() =>
        invalid('the installation drop key is not a valid X25519 private key', 'Clear it with `notre secrets remove DROP_KEY` so the next call generates one.'),
      ),
    )
    const publicKey = yield* agreement
      .publicKeyOf(privateKey)
      .pipe(
        Effect.mapError(() =>
          invalid('the installation drop key has no public key', 'Clear it with `notre secrets remove DROP_KEY` so the next call generates one.'),
        ),
      )
    const ownPublic = Base64Url.encode(yield* KeyAgreement.toBytes(publicKey).pipe(Effect.orDie))
    const ephemeral = yield* KeyAgreement.publicKey(KeyAgreement.x25519, ephemeralRaw).pipe(
      Effect.mapError(() => invalid('the envelope key is not an X25519 public key', 'Ask the sender to send the secret again.')),
    )
    const shared = yield* agreement
      .deriveSharedSecret(privateKey, ephemeral)
      .pipe(Effect.mapError(() => invalid('the envelope gives no shared secret', 'Ask the sender to send the secret again.')))
    const key = yield* deriveKey({ shared, salt, info: infoOf({ dropId: header.dropId, recipient: header.recipient, recipientKey: ownPublic }) })
    const aesKey = yield* Aead.key(Aead.aes256Gcm, key).pipe(Effect.orDie)
    return yield* aead
      .decrypt(aesKey, ciphertext, { nonce, aad: headerBytes })
      .pipe(
        Effect.mapError(() =>
          invalid(
            'the secret could not be opened: the key is wrong or the envelope was tampered with',
            'Open the drop on the device that registered the key, or ask the sender to send it again.',
          ),
        ),
      )
  }).pipe(Effect.withSpan('drop open'))
