import { WireError } from '@notrecode/kernel/errors'
import { negotiate, ProtocolRange } from '@notrecode/transport'
import { Option, Schema } from 'effect'
import { Did, FederatedParticipant, SignedBundle, SignedCapability, SignedHostRecord, SignedRevocation } from './contracts.ts'

/**
 * Signed by the participant key. `audience` pins it to one host so a captured request cannot be replayed elsewhere;
 * `input` is the operation's input in its JSON codec form, so the host decodes it with that operation's own codec.
 * The host serves only the operations `peers.operations` lists; any other id is denied before the kernel sees it.
 */
/**
 * Federation envelope versions. 1: the envelope before negotiation (no `protocol` field). 2: the signed envelope names
 * the versions its sender speaks, and the host answers with the one it used (`x-notrecode-federation-protocol`).
 */
export class FederationProtocol {
  static readonly supported: ProtocolRange = { min: 1, max: 2 }
  /** The response header naming the version the host answered in. */
  static readonly header = 'x-notrecode-federation-protocol'
  /** The version a host serves a request in, or `undefined` when they share none. A request without a range speaks 1. */
  static readonly negotiate = (requested: ProtocolRange | undefined, supported: ProtocolRange) => negotiate(supported, requested ?? { min: 1, max: 1 })
}

export const RequestPayload = Schema.Struct({
  operation: Schema.String,
  input: Schema.Json,
  participant: FederatedParticipant,
  /** Absent only for resource-free peer operations (discovery); every resource operation needs one. */
  capability: Schema.optionalKey(SignedCapability),
  audience: Did,
  correlationId: Schema.String,
  nonce: Schema.String,
  issuedAt: Schema.Int,
})
export type RequestPayload = typeof RequestPayload.Type

/**
 * `protocol` is the envelope versions the sender speaks (absent: version 1). It sits beside the signature, not inside the
 * signed payload: a version-1 host drops unknown payload keys before verifying, so a signed range would fail its check.
 * Changing it in flight can only pick another version both sides speak, never alter the signed call.
 */
export const SignedRequest = Schema.Struct({ payload: RequestPayload, signature: Schema.String, protocol: Schema.optionalKey(ProtocolRange) })
export type SignedRequest = typeof SignedRequest.Type

const encodeRequestJson = Schema.encodeSync(Schema.fromJsonString(Schema.toCodecJson(RequestPayload)))
const decodeJsonString = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

/**
 * The signed envelope in the form both sides hash: JSON, with an absent optional field simply dropped. Encoding through
 * the JSON text is what makes the value a `Json`, so a signer and a verifier take a wire value and nothing else.
 */
export class RequestWire {
  static readonly encode = (payload: RequestPayload): Schema.Json => Option.getOrElse(decodeJsonString(encodeRequestJson(payload)), () => null)
}
export const encodeCapability = Schema.encodeSync(Schema.toCodecJson(SignedCapability))
/** A non-federated call still addressed to an installation that no longer hosts the resource: follow the owner-signed record. */
export const Redirect = Schema.TaggedStruct('Redirect', { host: SignedHostRecord })
export type Redirect = typeof Redirect.Type

/** One NDJSON line of a streamed call: an encoded element, a redirect, or the typed error that ended the stream. */
export const StreamLine = Schema.Union([
  Schema.TaggedStruct('Element', { output: Schema.Unknown }),
  Schema.TaggedStruct('Moved', { host: SignedHostRecord }),
  WireError,
])
export type StreamLine = typeof StreamLine.Type

export const encodeStreamLine = Schema.encodeSync(Schema.fromJsonString(StreamLine))
export const movedLine = (host: SignedHostRecord): string => encodeStreamLine({ _tag: 'Moved', host })

export const encodeSignedBundle = Schema.encodeSync(Schema.toCodecJson(SignedBundle))
export const decodeSignedBundle = Schema.decodeUnknownEffect(Schema.fromJsonString(SignedBundle))
export const encodeSignedRevocation = Schema.encodeSync(Schema.toCodecJson(SignedRevocation))
export const decodeSignedRevocation = Schema.decodeUnknownEffect(Schema.fromJsonString(SignedRevocation))

export const wireStatus = (error: WireError): number => {
  switch (error._tag) {
    case 'OperationDenied':
    case 'ApprovalRequired':
      return 403
    case 'InvalidInput':
      return 400
    case 'ResolutionError':
      return 404
    case 'PlanDrift':
      return 409
    case 'OperationFailed':
      return 422
  }
}
