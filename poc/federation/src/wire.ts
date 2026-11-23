import { WireError } from '@maocode/kernel'
import { Schema } from 'effect'
import { ParticipantRef, SignedCapability } from './contracts.ts'

/**
 * Signed by the participant key. `audience` pins it to one host so a captured request cannot be replayed elsewhere.
 * `input` is the operation's input in its JSON codec form: the host decodes it with that codec (`invokeEncoded`).
 * The host serves only federated operations; any other id is denied before it reaches the kernel.
 */
export const RequestPayload = Schema.Struct({
  operation: Schema.String,
  input: Schema.Unknown,
  participant: ParticipantRef,
  capability: SignedCapability,
  audience: Schema.String,
  correlationId: Schema.String,
  nonce: Schema.String,
  issuedAt: Schema.Number,
})
export type RequestPayload = typeof RequestPayload.Type

export const SignedRequest = Schema.Struct({ payload: RequestPayload, signature: Schema.String })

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

/** One NDJSON line of a streamed call: an encoded output, or the typed error that ended the stream. */
export const StreamLine = Schema.Union([Schema.TaggedStruct('Output', { output: Schema.Unknown }), WireError])
