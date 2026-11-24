import { WireError } from '@maocode/kernel'
import { Schema } from 'effect'
import { Did, FederatedParticipant, SignedBundle, SignedCapability, SignedHostRecord, SignedRevocation } from './contracts.ts'

/**
 * Signed by the participant key. `audience` pins it to one host so a captured request cannot be replayed elsewhere;
 * `input` is the operation's input in its JSON codec form, so the host decodes it with that operation's own codec.
 * The host serves only the operations `peers.operations` lists; any other id is denied before the kernel sees it.
 */
export const RequestPayload = Schema.Struct({
  operation: Schema.String,
  input: Schema.Unknown,
  participant: FederatedParticipant,
  /** Absent only for resource-free peer operations (discovery); every resource operation needs one. */
  capability: Schema.optionalKey(SignedCapability),
  audience: Did,
  correlationId: Schema.String,
  nonce: Schema.String,
  issuedAt: Schema.Int,
})
export type RequestPayload = typeof RequestPayload.Type

export const SignedRequest = Schema.Struct({ payload: RequestPayload, signature: Schema.String })
export type SignedRequest = typeof SignedRequest.Type

export const encodeRequestPayload = Schema.encodeSync(RequestPayload)
export const encodeCapability = Schema.encodeSync(Schema.toCodecJson(SignedCapability))
export const decodeCapability = Schema.decodeUnknownOption(SignedCapability)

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
