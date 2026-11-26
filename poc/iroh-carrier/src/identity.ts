import { KeyIdentities, type KeyIdentity } from '@maocode/federation/identity'
import { Effect, Layer } from 'effect'
import { SecureRandom, Signature } from 'effect/crypto'
import type { Iroh } from './native.ts'

/**
 * Our identity and iroh's: the installation's Ed25519 seed is the iroh endpoint key, and the endpoint id is the same
 * 32 bytes the did:key embeds (plan §7.2, "two key systems" gone). The crypto layer is WebCrypto, as the relay channel's,
 * so Node and Bun run the same code.
 */
export class Identities {
  /** What `KeyIdentities` needs wherever the spike uses it; the relay's `relayCryptoLayer` in miniature. */
  static readonly layer = KeyIdentities.layer.pipe(Layer.provide(Signature.layerWebCrypto), Layer.provideMerge(SecureRandom.layerWebCrypto))

  /** An installation identity from its 32-byte seed, through the code the relay and federation plugins use. */
  static fromSeed(seed: Uint8Array): Effect.Effect<KeyIdentity, never, KeyIdentities> {
    return KeyIdentities.use(identities => identities.restore(seed))
  }

  /** The endpoint id iroh derives from the same seed: equal to the identity's public key, or the plan's claim is wrong. */
  static endpointIdOfSeed(iroh: Iroh, seed: Uint8Array): Uint8Array {
    return new Uint8Array(iroh.SecretKey.fromBytes(Array.from(seed)).public().toBytes())
  }

  /** The raw public key a did:key embeds (multibase `z…`, multicodec `ed25519-pub` `0xed 0x01`, then 32 bytes). */
  static publicKeyOfDid(identity: KeyIdentity): Uint8Array {
    // The identity already holds the multibase form; decoding it here keeps the comparison independent of `Signature`.
    const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
    const text = identity.multibase.slice(1)
    let value = 0n
    for (const char of text) {
      const digit = alphabet.indexOf(char)
      if (digit < 0) throw new Error(`not base58: ${char}`)
      value = value * 58n + BigInt(digit)
    }
    const bytes: Array<number> = []
    while (value > 0n) {
      bytes.unshift(Number(value % 256n))
      value /= 256n
    }
    return Uint8Array.from(bytes.slice(2))
  }
}
