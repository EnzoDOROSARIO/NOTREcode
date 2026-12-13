import { Effect, Layer, Result, Schema } from 'effect'
import { Aead, CryptoError, KeyAgreement, Kdf, KeyFormat, SecureRandom, Signature } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'

/**
 * Web Push cryptography: RFC 8291 message encryption and RFC 8292 VAPID, on `effect/crypto`, so the same code runs on
 * Node, workerd and a browser. The algorithm is ported from `@mmmike/web-push` (MIT); the reference is RFC 8291
 * Appendix A, whose exact aes128gcm body `test/web-push-crypto.test.ts` reproduces byte for byte.
 *
 * Two independent key pairs take part: the subscription's UA key (from the browser, `p256dh` + `auth`) and an
 * application-server key, ephemeral per message unless a sender JWK is given.
 */

/** A subscription's keys are unusable: re-subscribing on that device is the only fix. */
export class InvalidSubscription extends Schema.TaggedError<InvalidSubscription>()('InvalidSubscription', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const reSubscribeHint = 'Re-enable push notifications on that device in Settings → Notifications; the browser mints a fresh key pair.'

const jwkHint =
  'Store the private key as the JSON JWK WebCrypto exports (`crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" })` then `exportKey("jwk", privateKey)`), under secret:VAPID.'

/** Everything a push message needs from WebCrypto, on the platform's own `crypto.subtle`. */
export const webPushCryptoLayer = Layer.mergeAll(KeyAgreement.layerWebCrypto, Kdf.layerWebCrypto, Aead.layerWebCrypto, Signature.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
)

/** The services the cryptography needs; the plugin builds this layer once in setup. */
type WebPushCrypto = Layer.Success<typeof webPushCryptoLayer>

const utf8 = new TextEncoder()

const concat = (...parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const pointLength = 65
const authLength = 16

/** RFC 8291 §4: the record size advertised in the header. 4096 is the maximum a push service accepts. */
const recordSize = 4096

const invalid = (message: string): InvalidSubscription => new InvalidSubscription({ message, hint: reSubscribeHint })

export interface SubscriptionKeys {
  /** The subscription's `keys.p256dh`, base64url. */
  readonly p256dh: string
  /** The subscription's `keys.auth`, base64url. */
  readonly auth: string
}

export interface VapidAuthorizationOptions {
  /** The private JWK: `{ kty: 'EC', crv: 'P-256', d, x, y }`. Never logged, never returned. */
  readonly jwk: KeyFormat.JsonWebKey
  /** The push service's origin: VAPID's `aud` and the audience the JWT is signed for. */
  readonly audience: string
  /** `mailto:` or `https:` URL the push service can contact if notrecode misbehaves. */
  readonly subject: string
  /** Seconds since the epoch; the caller decides (VAPID allows at most 24 hours). */
  readonly expiresAt: number
}

export interface EncryptOptions extends SubscriptionKeys {
  /** The UTF-8 JSON payload; RFC 8291 §4 appends the 0x02 delimiter itself. */
  readonly plaintext: Uint8Array
  /** 16 random bytes normally; explicit so the RFC vector is reproducible. */
  readonly salt?: Uint8Array | undefined
  /** The application-server private JWK; an ephemeral key pair is generated when absent. */
  readonly senderJwk?: KeyFormat.JsonWebKey | undefined
}

/** The uncompressed P-256 point of a subscription, or a failure naming what was wrong with it. */
const subscriptionPublicKey = (encoded: string): Effect.Effect<Uint8Array, InvalidSubscription> => {
  const point = WebPush.decodeBase64Url(encoded)
  if (point === undefined) return Effect.fail(invalid('the subscription’s p256dh is not base64url'))
  if (point.length !== pointLength || point[0] !== 0x04)
    return Effect.fail(invalid(`the subscription’s p256dh is ${point.length} bytes; an uncompressed P-256 point is ${pointLength} bytes starting 0x04`))
  return Effect.succeed(point)
}

const subscriptionAuth = (encoded: string): Effect.Effect<Uint8Array, InvalidSubscription> => {
  const auth = WebPush.decodeBase64Url(encoded)
  if (auth === undefined) return Effect.fail(invalid('the subscription’s auth secret is not base64url'))
  if (auth.length !== authLength) return Effect.fail(invalid(`the subscription’s auth secret is ${auth.length} bytes; RFC 8291 fixes it at ${authLength}`))
  return Effect.succeed(auth)
}

/**
 * Web Push's two halves: the payload encryption a push service carries to the device, and the VAPID authorization that
 * names this installation as the sender. Every function is total over its inputs and reports `InvalidSubscription`
 * with a recovery path, because the keys arrive from a browser that may have rotated them.
 */
export class WebPush {
  /** The largest JSON payload one record carries: the record size minus the header, the delimiter and the tag. */
  static readonly maxPayloadBytes = recordSize - (16 + 4 + 1 + pointLength) - 16 - 1

  static readonly encodeBase64Url = (bytes: Uint8Array): string => Base64Url.encode(bytes)

  /** `undefined` for anything that is not base64url: subscription keys arrive from a browser, not from our code. */
  static readonly decodeBase64Url = (encoded: string): Uint8Array | undefined => {
    const decoded = Base64Url.decode(encoded)
    return Result.isSuccess(decoded) ? decoded.success : undefined
  }

  /** Refuses unusable keys when a subscription arrives, instead of at the first send to that device. */
  static readonly validateSubscription = (keys: SubscriptionKeys): Effect.Effect<void, InvalidSubscription> =>
    Effect.gen(function* () {
      yield* subscriptionPublicKey(keys.p256dh)
      yield* subscriptionAuth(keys.auth)
    })

  /** Base64url of the uncompressed point a VAPID JWK names: `applicationServerKey` on the browser side. */
  static readonly vapidPublicKey = (jwk: KeyFormat.JsonWebKey): Effect.Effect<string, InvalidSubscription> =>
    Effect.gen(function* () {
      const x = jwk.x === undefined ? undefined : WebPush.decodeBase64Url(jwk.x)
      const y = jwk.y === undefined ? undefined : WebPush.decodeBase64Url(jwk.y)
      if (x === undefined || y === undefined || x.length !== 32 || y.length !== 32)
        return yield* new InvalidSubscription({ message: 'the VAPID key is not a P-256 JWK: it needs 32-byte base64url `x` and `y`', hint: jwkHint })

      return WebPush.encodeBase64Url(concat(Uint8Array.of(0x04), x, y))
    })

  /**
   * The `Authorization` header of one push request: `vapid t=<ES256 JWT>, k=<application server key>`. The JWT's
   * signature is P1363 (WebCrypto's native 64-byte r‖s), which is what push services accept.
   */
  static readonly vapidAuthorization = (
    options: VapidAuthorizationOptions,
  ): Effect.Effect<string, InvalidSubscription | CryptoError.CryptoError, Signature.Signature> =>
    Effect.gen(function* () {
      const signature = yield* Signature.Signature
      const privateKey = yield* KeyFormat.decodePrivate(KeyFormat.jwk, Signature.ecdsaP256, options.jwk).pipe(
        Effect.mapError(() => new InvalidSubscription({ message: 'the VAPID key cannot be imported as a P-256 signing key', hint: jwkHint })),
      )
      const header = WebPush.encodeBase64Url(utf8.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
      const claims = WebPush.encodeBase64Url(utf8.encode(JSON.stringify({ aud: options.audience, exp: options.expiresAt, sub: options.subject })))
      const signed = yield* signature.sign(privateKey, utf8.encode(`${header}.${claims}`))
      const publicKey = yield* WebPush.vapidPublicKey(options.jwk)

      return `vapid t=${header}.${claims}.${WebPush.encodeBase64Url(signed)}, k=${publicKey}`
    })

  /**
   * One aes128gcm body: `salt ‖ rs ‖ idlen ‖ keyid ‖ ciphertext ‖ tag`, where `keyid` is the sender's uncompressed point
   * and the ciphertext is AES-128-GCM over `plaintext ‖ 0x02` (RFC 8291 §3.4, one record). The receiver derives the same
   * CEK and nonce from the ECDH secret, `auth` and `salt`, so it needs nothing else.
   */
  static readonly encrypt = (options: EncryptOptions): Effect.Effect<Uint8Array, InvalidSubscription | CryptoError.CryptoError, WebPushCrypto> =>
    Effect.gen(function* () {
      const receiverPoint = yield* subscriptionPublicKey(options.p256dh)
      const auth = yield* subscriptionAuth(options.auth)
      const agreement = yield* KeyAgreement.KeyAgreement
      const kdf = yield* Kdf.Kdf
      const aead = yield* Aead.Aead
      const random = yield* SecureRandom.SecureRandom

      const salt = options.salt ?? (yield* random.randomBytes(16))
      const sender =
        options.senderJwk === undefined
          ? (yield* agreement.generateKeyPair(KeyAgreement.ecdhP256)).privateKey
          : yield* KeyFormat.decodePrivate(KeyFormat.jwk, KeyAgreement.ecdhP256, options.senderJwk).pipe(
              Effect.mapError(
                () =>
                  new InvalidSubscription({
                    message: 'the application server key cannot be imported as a P-256 key agreement key',
                    hint: 'Generate it with crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }) and store the JSON JWK under secret:VAPID.',
                  }),
              ),
            )
      const senderPoint = yield* KeyAgreement.toBytes(yield* agreement.publicKeyOf(sender))
      const receiver = yield* KeyAgreement.publicKey(KeyAgreement.ecdhP256, receiverPoint)
      const shared = yield* agreement.deriveSharedSecret(sender, receiver)

      // HKDF with the auth secret as salt, over the ECDH secret and both public points (RFC 8291 §3.3).
      const ikm = yield* kdf.derive(Kdf.hkdfSha256, shared, {
        salt: auth,
        info: concat(utf8.encode('WebPush: info\x00'), receiverPoint, senderPoint),
        length: 32,
      })
      const cek = yield* Aead.key(
        Aead.aes128Gcm,
        yield* kdf.derive(Kdf.hkdfSha256, ikm, { salt, info: utf8.encode('Content-Encoding: aes128gcm\x00'), length: 16 }),
      )
      const nonce = yield* kdf.derive(Kdf.hkdfSha256, ikm, { salt, info: utf8.encode('Content-Encoding: nonce\x00'), length: 12 })
      const sealed = yield* aead.encrypt(cek, concat(options.plaintext, Uint8Array.of(0x02)), { nonce })

      const header = new Uint8Array(16 + 4 + 1 + pointLength)
      header.set(salt, 0)
      new DataView(header.buffer).setUint32(16, recordSize)
      header[20] = pointLength
      header.set(senderPoint, 21)
      return concat(header, sealed)
    })
}
