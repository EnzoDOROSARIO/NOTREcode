import { Schema } from 'effect'

export class UnknownResource extends Schema.TaggedError<UnknownResource>()('UnknownResource', {
  resource: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
}) {}

export class HostUnreachable extends Schema.TaggedError<HostUnreachable>()('HostUnreachable', {
  url: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
}) {}

export class InvalidRecord extends Schema.TaggedError<InvalidRecord>()('InvalidRecord', {
  reason: Schema.String,
  hint: Schema.String,
}) {}

export class FederationStorageFailure extends Schema.TaggedError<FederationStorageFailure>()('FederationStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const FederationError = Schema.Union([UnknownResource, HostUnreachable, InvalidRecord, FederationStorageFailure])
export type FederationError = typeof FederationError.Type

/** A peer operation failed on the host with its own typed error; `error` is that error's JSON form. */
export class PeerCallFailed extends Schema.TaggedError<PeerCallFailed>()('PeerCallFailed', {
  operation: Schema.String,
  host: Schema.String,
  error: Schema.Json,
  hint: Schema.String,
}) {}

/** The agent, worker or operation a share or a remote call names does not exist on the owner installation. */
export class ShareTargetMissing extends Schema.TaggedError<ShareTargetMissing>()('ShareTargetMissing', {
  target: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
}) {}
