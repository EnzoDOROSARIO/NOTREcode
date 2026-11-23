import { Context, Schema } from 'effect'
import { defineOperation } from '@maocode/kernel'

const resourcePattern = /^mao:\/\/(z[1-9A-HJ-NP-Za-km-z]+)\/thread\/([\w-]+)$/

/** `mao://<owner key multibase>/thread/<id>`: the owner key is part of the name, so the id never depends on who hosts it. */
export const ResourceId = Schema.String.check(Schema.isPattern(resourcePattern))

export const ownerDidOf = (resource: string): string | undefined => {
  const owner = resourcePattern.exec(resource)?.[1]
  return owner === undefined ? undefined : `did:key:${owner}`
}

export const ParticipantRef = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(['human', 'agent', 'bot', 'service', 'webhook', 'mcp', 'automation', 'worker']),
  installation: Schema.optionalKey(Schema.String),
})
export type ParticipantRef = typeof ParticipantRef.Type

export const Message = Schema.Struct({
  resource: ResourceId,
  seq: Schema.Int,
  author: ParticipantRef,
  text: Schema.String,
  correlationId: Schema.String,
  at: Schema.Number,
})
export type Message = typeof Message.Type

export const federatedOperations = ['messages.send', 'messages.list', 'messages.watch'] as const
export const FederatedOperationId = Schema.Literals(federatedOperations)
export type FederatedOperationId = typeof FederatedOperationId.Type

export const Capability = Schema.Struct({
  id: Schema.String,
  resource: ResourceId,
  issuer: Schema.String,
  grantee: Schema.String,
  operations: Schema.Array(FederatedOperationId),
  expiresAt: Schema.Number,
})
export type Capability = typeof Capability.Type

export const SignedCapability = Schema.Struct({ capability: Capability, signature: Schema.String })
export type SignedCapability = typeof SignedCapability.Type

/** Owner-signed statement "this resource is currently hosted here". `version` is the fencing epoch. */
export const HostRecord = Schema.Struct({
  resource: ResourceId,
  installation: Schema.String,
  url: Schema.String,
  version: Schema.Int,
  issuedAt: Schema.Number,
})
export type HostRecord = typeof HostRecord.Type

export const SignedHostRecord = Schema.Struct({ record: HostRecord, signature: Schema.String })
export type SignedHostRecord = typeof SignedHostRecord.Type

export const Invitation = Schema.Struct({ capability: SignedCapability, host: SignedHostRecord })
export type Invitation = typeof Invitation.Type

export const ThreadBundle = Schema.Struct({
  host: SignedHostRecord,
  title: Schema.String,
  nextSeq: Schema.Int,
  messages: Schema.Array(Message),
  revoked: Schema.Array(Schema.String),
})
export type ThreadBundle = typeof ThreadBundle.Type

export const SignedBundle = Schema.Struct({ bundle: ThreadBundle, signature: Schema.String })
export type SignedBundle = typeof SignedBundle.Type

export const HostLocation = Schema.Union([Schema.TaggedStruct('Local', {}), Schema.TaggedStruct('Remote', { host: SignedHostRecord })])
export type HostLocation = typeof HostLocation.Type

export class ResourceMoved extends Schema.TaggedError<ResourceMoved>()('ResourceMoved', { resource: Schema.String, host: SignedHostRecord }) {}

export class UnknownResource extends Schema.TaggedError<UnknownResource>()('UnknownResource', { resource: Schema.String, reason: Schema.String }) {}

export class HostUnreachable extends Schema.TaggedError<HostUnreachable>()('HostUnreachable', { url: Schema.String, reason: Schema.String }) {}

export class InvalidRecord extends Schema.TaggedError<InvalidRecord>()('InvalidRecord', { reason: Schema.String }) {}

export const FederationError = Schema.Union([ResourceMoved, UnknownResource, HostUnreachable, InvalidRecord])
export type FederationError = typeof FederationError.Type

const SendInput = Schema.Struct({ resource: ResourceId, text: Schema.String })
const ListInput = Schema.Struct({ resource: ResourceId })
const WatchInput = Schema.Struct({ resource: ResourceId, after: Schema.optionalKey(Schema.Int) })

export const threadsCreate = defineOperation({
  id: 'threads.create',
  kind: 'mutation',
  description: 'Create a thread hosted by this installation. Runs only when the user asked.',
  input: Schema.Struct({ title: Schema.String, id: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({ resource: ResourceId }),
})

export const messagesSend = defineOperation({
  id: 'messages.send',
  kind: 'mutation',
  description: 'Append a message to a thread, wherever it is hosted. Runs only when the user asked.',
  input: SendInput,
  output: Message,
  error: FederationError,
})

export const messagesList = defineOperation({ id: 'messages.list', kind: 'query', input: ListInput, output: Schema.Array(Message), error: FederationError })

export const messagesWatch = defineOperation({ id: 'messages.watch', kind: 'subscription', input: WatchInput, output: Message, error: FederationError })

export const capabilitiesGrant = defineOperation({
  id: 'capabilities.grant',
  kind: 'mutation',
  description: 'Sign a capability letting a participant of another installation use a resource this installation owns. Runs only when the user asked.',
  input: Schema.Struct({ resource: ResourceId, grantee: Schema.String, operations: Schema.Array(FederatedOperationId), ttlMs: Schema.Number }),
  output: Invitation,
  error: FederationError,
})

export const capabilitiesRevoke = defineOperation({
  id: 'capabilities.revoke',
  kind: 'mutation',
  description: 'Revoke a capability; the current host denies it from the next call. Reverse by granting a new one. Runs only when the user asked.',
  input: Schema.Struct({ resource: ResourceId, capabilityId: Schema.String }),
  output: Schema.Void,
})

export const capabilitiesAccept = defineOperation({
  id: 'capabilities.accept',
  kind: 'mutation',
  description: 'Store an invitation received from a resource owner. Runs only when the user asked.',
  input: Invitation,
  output: Schema.Void,
  error: FederationError,
})

export const resourcesAnnounce = defineOperation({
  id: 'resources.announce',
  kind: 'mutation',
  description: 'Record an owner-signed host record; rejected unless the owner key signed it and it is newer than the known one.',
  input: SignedHostRecord,
  output: Schema.Void,
  error: FederationError,
})

export const resourcesResolve = defineOperation({
  id: 'resources.resolve',
  kind: 'query',
  input: Schema.Struct({ resource: ResourceId }),
  output: HostLocation,
  error: FederationError,
})

export const hostingExport = defineOperation({
  id: 'hosting.export',
  kind: 'mutation',
  description:
    'Hand a thread this installation owns to another host. Stops local writes immediately (fencing). Reverse by exporting it back. Runs only when the user asked.',
  input: Schema.Struct({ resource: ResourceId, to: Schema.Struct({ installation: Schema.String, url: Schema.String }), confirm: Schema.Literal(true) }),
  output: SignedBundle,
  error: FederationError,
})

export const hostingImport = defineOperation({
  id: 'hosting.import',
  kind: 'mutation',
  description: 'Become the host of a thread from an owner-signed bundle. Runs only when the user asked.',
  input: SignedBundle,
  output: Schema.Void,
  error: FederationError,
})

/** Present only while serving an authenticated request from another installation. */
export class FederatedRequest extends Context.Service<FederatedRequest, { readonly capability: SignedCapability }>()('poc-federation/FederatedRequest') {}
