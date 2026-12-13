import type { KeyIdentities } from '@notrecode/federation'
import { Effect, Option, Schema } from 'effect'
import type { SignedDiscoveryRevocation, SignedEntry } from './contracts.ts'
import { SignedDiscoveryRevocation as RevocationSchema, SignedEntry as EntrySchema } from './contracts.ts'

const decodeEntry = Schema.decodeUnknownOption(EntrySchema)
const decodeRevocation = Schema.decodeUnknownOption(RevocationSchema)

/** Clocks drift; an entry stamped slightly in the future is still acceptable. */
const skewMillis = 300_000

export interface VerifyOptions {
  readonly identities: KeyIdentities['Service']
  /** The verifier's clock: an entry at or past its `expiresAt` is dropped. */
  readonly now: number
}

/**
 * An entry is usable only when its shape decodes, its TTL has not passed and the publisher's did:key signed it. Anyone may
 * relay it; the signature is the only thing that says who wrote it, so every read (local row or peer answer) goes through
 * here.
 */
export const verifySignedEntry = (value: Schema.Json, options: VerifyOptions): Effect.Effect<Option.Option<SignedEntry>> =>
  Effect.gen(function* () {
    const decoded = decodeEntry(value)
    if (Option.isNone(decoded)) return Option.none()
    const signed = decoded.value
    if (signed.entry.id.length === 0) return Option.none()
    if (signed.entry.expiresAt <= options.now) return Option.none()
    if (signed.entry.createdAt > options.now + skewMillis) return Option.none()
    const verified = yield* options.identities.verify({
      did: signed.entry.publisher,
      payload: signed.entry,
      signature: signed.signature,
    })

    return verified ? Option.some(signed) : Option.none()
  })

/** A revocation counts only when the publisher signed it; its target entry must name the same publisher. */
export const verifySignedRevocation = (value: Schema.Json, options: VerifyOptions): Effect.Effect<Option.Option<SignedDiscoveryRevocation>> =>
  Effect.gen(function* () {
    const decoded = decodeRevocation(value)
    if (Option.isNone(decoded)) return Option.none()
    const signed = decoded.value
    if (signed.revocation.entry.length === 0) return Option.none()
    if (signed.revocation.revokedAt > options.now + skewMillis) return Option.none()
    const verified = yield* options.identities.verify({
      did: signed.revocation.publisher,
      payload: signed.revocation,
      signature: signed.signature,
    })

    return verified ? Option.some(signed) : Option.none()
  })
