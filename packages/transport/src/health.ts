import { Effect, Layer } from 'effect'
import { Mac, SecureRandom } from 'effect/crypto'

/**
 * How a server shows on `GET /health?nonce=<nonce>` that it holds a secret the asker knows too, without sending it: the
 * HMAC-SHA256 of the nonce under that secret. A program that merely listens on the address cannot compute it, and an
 * answer it saw earlier fits no other nonce. The plugins that check webhook signatures have their own few lines of this,
 * because a package cannot import a plugin.
 */

const encoder = new TextEncoder()

/** Bounded, so an unauthenticated request cannot make the server sign text of its choosing beyond one short word. */
const noncePattern = /^[\w-]{16,128}$/u

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const macLayer = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))

const proofOf = (secret: string, nonce: string) =>
  Effect.gen(function* () {
    const mac = yield* Mac.Mac
    const key = yield* Mac.key(Mac.hmacSha256, encoder.encode(secret))
    const tag = yield* mac.sign(key, encoder.encode(`notrecode health ${nonce}`))

    return hex(tag)
  }).pipe(Effect.provide(macLayer), Effect.orDie)

export const HealthProof = {
  /** A fresh question. Asked once: a nonce used twice would accept a recorded answer. */
  nonce: Effect.flatMap(SecureRandom.SecureRandom, random => random.randomBytes(16)).pipe(Effect.map(hex), Effect.provide(SecureRandom.layerWebCrypto)),
  /** The server's answer to the request's `nonce`; `undefined` when it asks for none, or for a malformed one. */
  answer: Effect.fn('health proof')(function* (secret: string, requestUrl: string) {
    const nonce = new URLSearchParams(requestUrl.split('?')[1] ?? '').get('nonce')

    return nonce !== null && noncePattern.test(nonce) ? yield* proofOf(secret, nonce) : undefined
  }),
  /** Whether `proof` answers `nonce` under `secret`, compared in constant time. */
  holds: (options: { readonly secret: string; readonly nonce: string; readonly proof: string }) =>
    Effect.map(proofOf(options.secret, options.nonce), expected => {
      const [left, right] = [encoder.encode(options.proof), encoder.encode(expected)]

      return left.length === right.length && Mac.timingSafeEqual(left, right)
    }),
}
