import { ApprovalRequired, InvalidInput, OperationDenied, ResolutionError } from '@maocode/kernel'
import { Schema } from 'effect'
import {
  HostUnreachable,
  InvalidRecord,
  Message,
  messagesList,
  messagesSend,
  messagesWatch,
  ParticipantRef,
  ResourceMoved,
  SignedCapability,
  UnknownResource,
} from './contracts.ts'

export const FederatedCall = Schema.Union([
  Schema.TaggedStruct('messages.send', { input: messagesSend.input }),
  Schema.TaggedStruct('messages.list', { input: messagesList.input }),
  Schema.TaggedStruct('messages.watch', { input: messagesWatch.input }),
])
export type FederatedCall = typeof FederatedCall.Type

/** Signed by the participant key. `audience` pins it to one host so a captured request cannot be replayed elsewhere. */
export const RequestPayload = Schema.Struct({
  call: FederatedCall,
  participant: ParticipantRef,
  capability: SignedCapability,
  audience: Schema.String,
  correlationId: Schema.String,
  nonce: Schema.String,
  issuedAt: Schema.Number,
})
export type RequestPayload = typeof RequestPayload.Type

export const SignedRequest = Schema.Struct({ payload: RequestPayload, signature: Schema.String })
export type SignedRequest = typeof SignedRequest.Type

export const WireError = Schema.Union([
  OperationDenied,
  ApprovalRequired,
  ResolutionError,
  InvalidInput,
  ResourceMoved,
  UnknownResource,
  HostUnreachable,
  InvalidRecord,
])
export type WireError = typeof WireError.Type

export const isWireError = Schema.is(WireError)

export const wireStatus = (error: WireError): number => {
  switch (error._tag) {
    case 'OperationDenied':
    case 'ApprovalRequired':
      return 403
    case 'ResourceMoved':
      return 409
    case 'UnknownResource':
      return 404
    case 'InvalidInput':
    case 'InvalidRecord':
      return 400
    case 'ResolutionError':
    case 'HostUnreachable':
      return 502
  }
}

export const WatchLine = Schema.Union([Schema.TaggedStruct('Message', { message: Message }), WireError])
export type WatchLine = typeof WatchLine.Type
