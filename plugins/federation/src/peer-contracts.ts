import { contribute, defineOperation } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { FederationStorageFailure, HostUnreachable, InvalidRecord, PeerCallFailed, UnknownResource } from './errors.ts'
import { Did, HostUrl, ResourceId } from './resources.ts'

/** What a peer call can fail with locally: no record or key, an unreachable host, or the host's typed error. */
export const PeerError = Schema.Union([UnknownResource, HostUnreachable, InvalidRecord, FederationStorageFailure, PeerCallFailed])
export type PeerError = typeof PeerError.Type

/**
 * One operation peers may call on this installation. `resourceField` names the input field that holds the owner-keyed
 * resource id the capability must cover; without it the operation is resource-free and only the request signature
 * authorizes it (discovery). `resourceKind` is what `capabilities.grant` checks the resource against. `requires` lets a
 * read ride on another grant (`threads.get` on a `messages.list` capability).
 */
export const PeerOperation = Schema.Struct({
  operation: Schema.NonEmptyString,
  resourceKind: Schema.optionalKey(Schema.NonEmptyString),
  resourceField: Schema.optionalKey(Schema.NonEmptyString),
  requires: Schema.optionalKey(Schema.NonEmptyString),
})
export type PeerOperation = typeof PeerOperation.Type

export const peersOperations = defineOperation({
  id: 'peers.operations',
  kind: 'query',
  description:
    'The operations other installations may call here, each with the resource kind and input field its capability covers. Plugins add entries with `allowPeerOperations` (a finalize contribution); anything not listed is refused before the kernel sees it.',
  input: Schema.Struct({}),
  output: Schema.Array(PeerOperation),
})

/** Adds operations to the peer allowlist. Put the result in a plugin setup, like `exposeTools`. */
export const allowPeerOperations = (options: { readonly name: string; readonly entries: ReadonlyArray<PeerOperation> }) =>
  contribute(peersOperations).finalize({ name: `allow-${options.name}`, map: known => Effect.succeed([...known, ...options.entries]) })

export const peersCall = defineOperation({
  id: 'peers.call',
  kind: 'mutation',
  description:
    'Calls a peer operation on the installation hosting `resource`, signed as the calling participant with the capability it holds there. Input and output are the JSON forms; outgoing input passes the redaction rules. Runs only when the user asked or a plugin acts for them.',
  input: Schema.Struct({ resource: ResourceId, operation: Schema.NonEmptyString, input: Schema.Json }),
  output: Schema.Json,
  error: PeerError,
})

export const peersWatch = defineOperation({
  id: 'peers.watch',
  kind: 'subscription',
  description: 'Streams a peer subscription on the installation hosting `resource`, signed as the calling participant; elements are JSON.',
  input: Schema.Struct({ resource: ResourceId, operation: Schema.NonEmptyString, input: Schema.Json }),
  output: Schema.Json,
  error: PeerError,
})

export const OfferKind = Schema.String
/** One thing another installation shares with a participant here: the resource, what may be called and until when. */
export const Offer = Schema.Struct({
  resource: ResourceId,
  kind: OfferKind,
  /** The agent id, worker id or thread id inside the owner installation. */
  name: Schema.String,
  operations: Schema.Array(Schema.String),
  expiresAt: Schema.Int,
  capabilityId: Schema.String,
  /** The signed invitation, accepted as-is with `capabilities.accept`. */
  invitation: Schema.Json,
})
export type Offer = typeof Offer.Type

export const peersOffers = defineOperation({
  id: 'peers.offers',
  kind: 'query',
  description:
    'What this installation shares with the calling peer participant: agents, workers and threads it holds an unrevoked, unexpired grant for. Peers reach it through `peers.discover`.',
  input: Schema.Struct({}),
  output: Schema.Array(Offer),
})

/** One thread another installation shared with the calling participant, as this installation already holds it. */
const CachedRemoteThread = Schema.Struct({
  resource: ResourceId,
  title: Schema.String,
  owner: Did,
  /** When the owner last answered `threads.get` for this resource here. */
  fetchedAt: Schema.Int,
})

/**
 * The shared threads this installation already knows, read from its own cache: what a caller can name while the owner
 * is unreachable, since a cached title is enough to open or cite a thread. It never refreshes — asking an owner is
 * `threads.list`'s job — and it carries titles only, never messages.
 */
export const remoteThreadsCached = defineOperation({
  id: 'federation.remoteThreads.cached',
  kind: 'query',
  description:
    "The threads other installations shared with the calling participant, read from this installation's own cache: resource id, title, owner and when the owner last answered. Never asks an owner, so it answers the same with the peer unreachable, and it holds titles only, never messages.",
  input: Schema.Struct({}),
  output: Schema.Array(CachedRemoteThread),
  error: FederationStorageFailure,
})

export const peersDiscover = defineOperation({
  id: 'peers.discover',
  kind: 'mutation',
  description:
    'Asks the installation at `url` what it shares with the calling participant (agents, workers, threads), optionally filtered by kind. `accept: true` stores every offered invitation here so it can be used at once. Runs only when the user asked.',
  input: Schema.Struct({
    url: HostUrl,
    kind: Schema.optionalKey(OfferKind),
    accept: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({ installation: Did, offers: Schema.Array(Offer), accepted: Schema.Int }),
  error: PeerError,
})

/**
 * A signed resource-free call to another installation: the operation must be in its `peers.operations` allowlist and no
 * capability is involved. Signed as this installation's key, so an app-local participant can still ask. Discovery and
 * pre-move probes reach peers this way; people never need it directly.
 */
export const peersAsk = defineOperation({
  id: 'peers.ask',
  kind: 'mutation',
  description:
    'Calls a resource-free peer operation on the installation at `url`, signed as this installation (no capability). The host must list the operation in peers.operations; the answer is untrusted JSON the caller verifies. Internal: discovery and pre-move probes use it. Runs only when the user asked.',
  input: Schema.Struct({ url: HostUrl, operation: Schema.NonEmptyString, input: Schema.Json }),
  output: Schema.Json,
  error: PeerError,
})

/**
 * Which of the given thread-setting keys the installation at the other end knows: a setting whose plugin is missing or
 * older there is left behind by a move instead of refusing it. Resource-free and answered from the settings registry,
 * never from values; `hosting.export` asks for it before a move. Internal: peers call it, people see its effect in the
 * export preview.
 */
export const hostingProbe = defineOperation({
  id: 'hosting.probe',
  kind: 'query',
  description:
    'Which of the given thread-setting keys this installation knows, so a move can leave the rest behind instead of refusing. A peer calls it before a move; without the config plugin every key is unknown.',
  input: Schema.Struct({ settings: Schema.Array(Schema.NonEmptyString) }),
  output: Schema.Struct({ known: Schema.Array(Schema.String), unknown: Schema.Array(Schema.String) }),
})

/**
 * The host's gate for one peer request, after the envelope checks: the operation is allowlisted, the resource is named,
 * the capability covers it and is not revoked. Records the outcome in the share audit. Internal: the peer app calls it.
 */
export const peersAuthorize = defineOperation({
  id: 'peers.authorize',
  kind: 'mutation',
  description:
    'Authorizes one signed peer request against the allowlist, its capability and the revocation list, and audits the outcome. Runs only when the peer app received a signed request; never on its own.',
  input: Schema.Struct({
    operation: Schema.String,
    input: Schema.Json,
    participant: Schema.String,
    capability: Schema.optionalKey(Schema.Json),
  }),
  output: Schema.Union([Schema.TaggedStruct('Allowed', { resource: Schema.NullOr(Schema.String) }), Schema.TaggedStruct('Denied', { reason: Schema.String })]),
})

/** Applies this installation's redaction rules to a JSON value about to leave it. Internal: the peer app calls it. */
export const peersRedact = defineOperation({
  id: 'peers.redact',
  kind: 'query',
  description: "Applies this installation's redaction rules to a JSON value about to leave it.",
  input: Schema.Struct({ value: Schema.Json }),
  output: Schema.Json,
})
