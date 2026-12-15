import { Effect, Layer, Result, Schema } from 'effect'
import { Aead, Kdf, KeyAgreement, SecureRandom } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'
import { ProvisionEnvelopeHeader, ProvisionFailure, SealedProvision } from './provision-contracts.ts'

/* oxlint-disable antislop/no-export-bag -- this module is the one sealing seam: the plugin's send and receive both build the layer and read the header, so these helpers are exported together. */
/**
 * Sealing one credential for one enrolled machine, and opening it on that machine. The construction is the base mode
 * `plugins/relay` and `plugins/drop` already use, and every primitive is Effect's WebCrypto one, so the same code runs
 * on Node, workerd and a browser: an ephemeral X25519 key per delivery, HKDF-SHA-256 over the shared secret, AES-256-GCM
 * with the encoded header as additional data.
 *
 * The header is this protocol's own, because the binding differs from a drop's: a provisioning envelope cannot be moved
 * to another receipt, machine, alias, approval digest or lifetime. The plaintext is the credential value alone; the alias
 * it lands under is in the authenticated header, so a rewritten envelope fails to open instead of landing somewhere else.
 */

/** What sealing and opening need: all WebCrypto, so one layer serves the server and a worker. */
export const ProvisionCryptoLayer = Layer.mergeAll(KeyAgreement.layerWebCrypto, Kdf.layerWebCrypto, Aead.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
)
export type ProvisionCrypto = KeyAgreement.KeyAgreement | Kdf.Kdf | Aead.Aead | SecureRandom.SecureRandom

/** The protocol name in the HKDF `info`, so a provisioning key never derives the same key as anything else here. */
const provisionProtocolId = 'notrecode account provisioning v1'

const utf8 = new TextEncoder()
const text = new TextDecoder()

const invalid = (message: string, hint: string) => new ProvisionFailure({ reason: 'invalid', message, hint })

const bytesOf = (encoded: string): Uint8Array | undefined => {
  const decoded = Base64Url.decode(encoded)
  return Result.isSuccess(decoded) ? decoded.success : undefined
}

/**
 * The header's canonical bytes, in a fixed field order: the same bytes are the additional data at both ends, so nothing
 * in an envelope can be changed without the ciphertext failing.
 */
const encodeHeader = (header: ProvisionEnvelopeHeader): Uint8Array =>
  utf8.encode(
    JSON.stringify({
      v: header.v,
      receipt: header.receipt,
      account: header.account,
      provider: header.provider,
      credentialKind: header.credentialKind,
      transfer: header.transfer,
      target: { kind: header.target.kind, deviceId: header.target.deviceId },
      alias: header.alias,
      digest: header.digest,
      expiresAt: header.expiresAt,
    }),
  )

const decodeHeader = (bytes: Uint8Array) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(ProvisionEnvelopeHeader))(text.decode(bytes)).pipe(
    Effect.mapError(() =>
      invalid(
        'the delivery header is unreadable, so nothing here says what the envelope is for',
        'Ask the owner to send it again with the same notrecode version, then retry.',
      ),
    ),
  )

/**
 * The header an envelope is bound to, read without opening it: enough to refuse an expired delivery, or one for another
 * receipt, before the ciphertext is touched. Every field stays authenticated — a rewritten header makes the open fail.
 */
export const readProvisionHeader = Effect.fn('provision header read')(function* (
  envelope: SealedProvision,
): Effect.fn.Return<ProvisionEnvelopeHeader, ProvisionFailure> {
  const bytes = bytesOf(envelope.header)
  if (bytes === undefined) return yield* invalid('the delivery header is not base64url', 'Ask the owner to send it again, then retry.')
  return yield* decodeHeader(bytes)
})

/** The HKDF `info`: the protocol, the receipt the envelope belongs to and the recipient's public key. */ const infoOf = (options: {
  readonly receipt: string
  readonly recipientKey: string
}): Uint8Array => utf8.encode(`${provisionProtocolId}|${options.receipt}|${options.recipientKey}`)

const deriveKey = Effect.fn('derive key')(function* (options: { readonly shared: Uint8Array; readonly salt: Uint8Array; readonly info: Uint8Array }) {
  const kdf = yield* Kdf.Kdf
  return yield* kdf
    .derive(Kdf.hkdfSha256, options.shared, { salt: options.salt, info: options.info, length: 32 })
    .pipe(
      Effect.mapError(() => invalid('the delivery key could not be derived', 'Retry; if it keeps failing, check the ai-accounts version on both machines.')),
    )
})

/**
 * Seals one credential value for one machine's public key. The value enters as a plain string and leaves as ciphertext:
 * it is never logged, never returned and never part of the header.
 */
export const sealProvision = (options: {
  readonly recipientKey: string
  readonly header: ProvisionEnvelopeHeader
  readonly value: string
}): Effect.Effect<SealedProvision, ProvisionFailure, ProvisionCrypto> =>
  Effect.gen(function* () {
    const recipientRaw = bytesOf(options.recipientKey)
    if (recipientRaw === undefined || recipientRaw.length !== 32)
      return yield* invalid(
        'the receiving machine’s key is not a base64url X25519 public key',
        'Ask the owner to open notrecode once on that machine, so it registers its key, then send again.',
      )
    const agreement = yield* KeyAgreement.KeyAgreement
    const random = yield* SecureRandom.SecureRandom
    const aead = yield* Aead.Aead
    const recipient = yield* KeyAgreement.publicKey(KeyAgreement.x25519, recipientRaw).pipe(
      Effect.mapError(() =>
        invalid('the receiving machine’s key is not an X25519 public key', 'Ask the owner to register a fresh key on that machine, then send again.'),
      ),
    )
    const ephemeral = yield* agreement
      .generateKeyPair(KeyAgreement.x25519)
      .pipe(Effect.mapError(() => invalid('an ephemeral delivery key could not be generated', 'Retry; this needs a platform with WebCrypto X25519.')))
    const ephemeralPublic = Base64Url.encode(yield* KeyAgreement.toBytes(ephemeral.publicKey).pipe(Effect.orDie))
    const shared = yield* agreement
      .deriveSharedSecret(ephemeral.privateKey, recipient)
      .pipe(
        Effect.mapError(() =>
          invalid('the receiving machine’s key gives no shared secret', 'Check that its registered key is an X25519 key, then send again.'),
        ),
      )
    const salt = yield* random.randomBytes(32)
    const nonce = yield* random.randomBytes(12)
    const headerBytes = encodeHeader(options.header)
    const key = yield* deriveKey({ shared, salt, info: infoOf({ receipt: options.header.receipt, recipientKey: options.recipientKey }) })
    const aesKey = yield* Aead.key(Aead.aes256Gcm, key).pipe(Effect.orDie)
    const ciphertext = yield* aead
      .encrypt(aesKey, utf8.encode(options.value), { nonce, aad: headerBytes })
      .pipe(Effect.mapError(() => invalid('the credential could not be sealed', 'Retry; if it keeps failing, check the ai-accounts version on both machines.')))

    return {
      v: 1,
      header: Base64Url.encode(headerBytes),
      ephemeral: ephemeralPublic,
      salt: Base64Url.encode(salt),
      nonce: Base64Url.encode(nonce),
      ciphertext: Base64Url.encode(ciphertext),
    } satisfies SealedProvision
  }).pipe(Effect.withSpan('accounts provision seal'))

/**
 * Opens an envelope with this machine's private key and answers the header it was bound to and the credential. A wrong
 * key, a tampered header or a tampered ciphertext all fail as `invalid`, and no plaintext reaches the error.
 */
export const openProvision = (options: {
  readonly privateKey: string
  readonly envelope: SealedProvision
  /** What the caller already knows: the receipt the delivery names. A header bound to another one is refused. */
  readonly expect: { readonly receipt: string }
}): Effect.Effect<{ readonly header: ProvisionEnvelopeHeader; readonly value: string }, ProvisionFailure, ProvisionCrypto> =>
  Effect.gen(function* () {
    const privateRaw = bytesOf(options.privateKey)
    if (privateRaw === undefined || privateRaw.length !== 32)
      return yield* invalid(
        'this machine’s provisioning key is not base64url X25519',
        'Set a fresh key with `notre secrets set DROP_KEY` on this machine, register its public half with the sending installation, then ask for the send again.',
      )
    const headerBytes = bytesOf(options.envelope.header)
    if (headerBytes === undefined) return yield* invalid('the delivery header is not base64url', 'Ask the owner to send it again, then retry.')
    const header = yield* decodeHeader(headerBytes)
    if (header.receipt !== options.expect.receipt)
      return yield* invalid(
        `the delivery is bound to receipt ${header.receipt}, not ${options.expect.receipt}`,
        'Ask the owner to send the receipt you named, or read the one that arrived with `notre accounts provision list`.',
      )
    const ephemeralRaw = bytesOf(options.envelope.ephemeral)
    const salt = bytesOf(options.envelope.salt)
    const nonce = bytesOf(options.envelope.nonce)
    const ciphertext = bytesOf(options.envelope.ciphertext)
    if (ephemeralRaw === undefined || salt === undefined || nonce === undefined || ciphertext === undefined)
      return yield* invalid('the delivery is not base64url where it must be', 'Ask the owner to send it again, then retry.')
    const agreement = yield* KeyAgreement.KeyAgreement
    const aead = yield* Aead.Aead
    const privateKey = yield* KeyAgreement.privateKey(KeyAgreement.x25519, privateRaw).pipe(
      Effect.mapError(() =>
        invalid(
          'this machine’s provisioning key is not a valid X25519 private key',
          'Set a fresh key with `notre secrets set DROP_KEY` on this machine, register its public half, then ask for the send again.',
        ),
      ),
    )
    const ownPublic = Base64Url.encode(
      yield* Effect.flatMap(agreement.publicKeyOf(privateKey), publicKey => KeyAgreement.toBytes(publicKey)).pipe(
        Effect.mapError(() =>
          invalid(
            'this machine’s provisioning key has no public key',
            'Set a fresh key with `notre secrets set DROP_KEY` on this machine, register its public half, then ask for the send again.',
          ),
        ),
      ),
    )
    const ephemeral = yield* KeyAgreement.publicKey(KeyAgreement.x25519, ephemeralRaw).pipe(
      Effect.mapError(() => invalid('the delivery was not sealed to an X25519 key', 'Ask the owner to send it again, then retry.')),
    )
    const shared = yield* agreement
      .deriveSharedSecret(privateKey, ephemeral)
      .pipe(Effect.mapError(() => invalid('the delivery gives no shared secret for this machine', 'Ask the owner to send it to this machine, then retry.')))
    const key = yield* deriveKey({ shared, salt, info: infoOf({ receipt: header.receipt, recipientKey: ownPublic }) })
    const aesKey = yield* Aead.key(Aead.aes256Gcm, key).pipe(Effect.orDie)
    const plaintext = yield* aead
      .decrypt(aesKey, ciphertext, { nonce, aad: headerBytes })
      .pipe(
        Effect.mapError(() =>
          invalid(
            'the delivery could not be opened: it was sealed for another machine, or it was altered',
            'Send it to this machine (its key is the one registered with the sending installation), or ask the owner to send it again.',
          ),
        ),
      )

    return { header, value: text.decode(plaintext) }
  }).pipe(Effect.withSpan('accounts provision open'))
