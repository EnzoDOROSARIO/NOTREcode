import { Context, Effect, Layer, PubSub, type Scope } from 'effect'
import type { HttpClient } from 'effect/http'
import type { SignedHostRecord } from './contracts.ts'
import type { KeyIdentity } from './identity.ts'

/**
 * Wraps the HTTP client peer calls use, with the installation key: the host provides it when a transport other than plain
 * HTTP reaches some peers (`@notrecode/relay/peer` dials `relays://` peers). Read with `Effect.serviceOption`; absent,
 * peers are plain HTTP.
 */
export class FederationPeerClient extends Context.Service<
  FederationPeerClient,
  (options: { readonly client: HttpClient.HttpClient; readonly identity: KeyIdentity }) => Effect.Effect<HttpClient.HttpClient, never, Scope.Scope>
>()('notrecode/federation/FederationPeerClient') {}

/** What one installation provides to its plugins once: its key and the address peers reach it at. */
export class LocalInstallation extends Context.Service<LocalInstallation, { readonly identity: KeyIdentity; readonly url: string }>()(
  'notrecode/federation/LocalInstallation',
) {}

/**
 * In-process change feed of owner-signed host records. A watch opened on a locally hosted resource ends when its
 * thread moves, and the peer-facing watch response carries `Moved { host }` so the watcher can follow the redirect.
 * Keyed by the entry point so a plugin reload keeps the feed, like the threads plugin keeps its own.
 */
export class FederationEvents extends Context.Service<FederationEvents, { readonly moved: PubSub.PubSub<SignedHostRecord> }>()(
  'notrecode/federation/FederationEvents',
) {}

export const layerFederationEvents: Layer.Layer<FederationEvents> = Layer.effect(
  FederationEvents,
  // audit-justified unbounded-queue: one record per owner-signed thread move; rare by construction
  Effect.map(PubSub.unbounded<SignedHostRecord>(), moved => FederationEvents.of({ moved })),
)
