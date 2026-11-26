import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { KeyFormat, Signature } from 'effect/crypto'
import { WebPush, webPushCryptoLayer } from '../src/web-push/crypto.ts'

const utf8 = new TextEncoder()
const text = new TextDecoder()

/**
 * RFC 8291 Appendix A, verbatim: the subscription's auth secret and P-256 point, the application server's private
 * scalar and public point, the salt, the plaintext and the aes128gcm body the RFC publishes. A byte-for-byte match is
 * the whole encryption check: a wrong record size, idlen or padding byte changes the output.
 */
const vector = {
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  plaintext: 'When I grow up, I want to be a watermelon',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
} as const

const bytes = (encoded: string): Uint8Array => {
  const decoded = WebPush.decodeBase64Url(encoded)
  assert.isDefined(decoded, `${encoded} decodes as base64url`)
  if (decoded === undefined) throw new Error('unreachable')
  return decoded
}

/** The sender's private key as the RFC states it: `d` plus the public point split into `x` and `y`. */
const senderJwk = (): KeyFormat.JsonWebKey => {
  const point = bytes(vector.asPublic)
  assert.strictEqual(point.length, 65)
  assert.strictEqual(point[0], 0x04)
  return {
    kty: 'EC',
    crv: 'P-256',
    d: vector.asPrivate,
    x: WebPush.encodeBase64Url(point.slice(1, 33)),
    y: WebPush.encodeBase64Url(point.slice(33, 65)),
  }
}

describe('web push crypto', () => {
  it.effect('encrypts the RFC 8291 Appendix A payload to the RFC’s exact aes128gcm body', () =>
    Effect.gen(function* () {
      const body = yield* WebPush.encrypt({
        plaintext: utf8.encode(vector.plaintext),
        p256dh: vector.uaPublic,
        auth: vector.auth,
        salt: bytes(vector.salt),
        senderJwk: senderJwk(),
      })
      assert.strictEqual(WebPush.encodeBase64Url(body), vector.body)
      // The same key as a JWK names the RFC's application server point, which is what the browser subscribes with.
      assert.strictEqual(yield* WebPush.vapidPublicKey(senderJwk()), vector.asPublic)
    }).pipe(Effect.provide(webPushCryptoLayer)),
  )

  it.effect('a random salt and sender key still produce a header the receiver can parse', () =>
    Effect.gen(function* () {
      const body = yield* WebPush.encrypt({ plaintext: utf8.encode('hello'), p256dh: vector.uaPublic, auth: vector.auth })
      // salt(16) ‖ rs(4, big endian) ‖ idlen(1) ‖ keyid(65 uncompressed point) ‖ ciphertext ‖ tag(16)
      assert.strictEqual(body.length, 16 + 4 + 1 + 65 + 'hello'.length + 1 + 16)
      assert.strictEqual(new DataView(body.buffer, body.byteOffset).getUint32(16), 4096)
      assert.strictEqual(body[20], 65)
      assert.strictEqual(body[21], 0x04)
    }).pipe(Effect.provide(webPushCryptoLayer)),
  )

  it.effect('rejects a subscription whose p256dh is not a 65-byte uncompressed point or whose auth is not 16 bytes', () =>
    Effect.gen(function* () {
      const compressed = yield* Effect.flip(
        WebPush.encrypt({ plaintext: utf8.encode('x'), p256dh: WebPush.encodeBase64Url(bytes(vector.uaPublic).slice(0, 33)), auth: vector.auth }),
      )
      assert.strictEqual(compressed._tag, 'InvalidSubscription')
      const shortAuth = yield* Effect.flip(
        WebPush.encrypt({ plaintext: utf8.encode('x'), p256dh: vector.uaPublic, auth: WebPush.encodeBase64Url(new Uint8Array(8)) }),
      )
      assert.strictEqual(shortAuth._tag, 'InvalidSubscription')
    }).pipe(Effect.provide(webPushCryptoLayer)),
  )

  it.effect('builds a VAPID authorization whose ES256 JWT verifies with the application server key', () =>
    Effect.gen(function* () {
      const signature = yield* Signature.Signature
      const pair = yield* signature.generateKeyPair(Signature.ecdsaP256)
      const jwk = yield* KeyFormat.encode(KeyFormat.jwk, pair.privateKey)
      const publicKey = yield* WebPush.vapidPublicKey(jwk)
      assert.strictEqual(publicKey, WebPush.encodeBase64Url(yield* Signature.toBytes(pair.publicKey)))

      const authorization = yield* WebPush.vapidAuthorization({ jwk, audience: 'https://push.example.net', subject: 'mailto:a@b.c', expiresAt: 1_800_000_000 })
      const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(authorization)
      assert.isNotNull(match)
      if (match === null) throw new Error('unreachable')
      const [, header, claims, encodedSignature, key] = match
      assert.deepStrictEqual(JSON.parse(text.decode(bytes(header ?? ''))), { typ: 'JWT', alg: 'ES256' })
      assert.deepStrictEqual(JSON.parse(text.decode(bytes(claims ?? ''))), { aud: 'https://push.example.net', exp: 1_800_000_000, sub: 'mailto:a@b.c' })
      const signed = bytes(encodedSignature ?? '')
      // ES256 is P1363 r‖s, not DER: 32 bytes per coordinate.
      assert.strictEqual(signed.length, 64)
      assert.isTrue(yield* signature.verify(pair.publicKey, signed, utf8.encode(`${header}.${claims}`)))
      assert.strictEqual(key, publicKey)
    }).pipe(Effect.provide(webPushCryptoLayer)),
  )
})
