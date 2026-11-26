import type { KernelShape } from '@maocode/kernel'
import { Context, type Effect, type Option, Schema, type Scope } from 'effect'
import type { HttpServerRequest, HttpServerResponse } from 'effect/http'

/** A peer-facing HTTP app (federation's): what a paired installation reaches over an `http` relay channel. */
export type PeerApp = Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, HttpServerRequest.HttpServerRequest | Scope.Scope>

/**
 * Where a composition root that hosts federation itself (the runtime) hands its peer app to the relay. Read when the
 * relay connection starts; `None` refuses peer channels with a hint. Kernels whose plugins get federation's services
 * directly (`startInstallation`) need no such service: the relay builds the app from them.
 */
export class RelayPeerApp extends Context.Service<RelayPeerApp, { readonly app: (kernel: KernelShape) => Effect.Effect<Option.Option<PeerApp>> }>()(
  'maocode/relay/RelayPeerApp',
) {}

/** `plugins.builtin.relay.config`. Off until `url` names a relay; `appUrl` is the page a pairing link opens. */
export const RelayOptions = Schema.Struct({
  /** The relay's WebSocket URL, such as `wss://relay.example.com` (a `@maocode/relay/node` relay or the Cloudflare one). */
  url: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^wss?:\/\//))),
  /** The web app a phone opens from the pairing link; the link fields travel in its fragment. */
  appUrl: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^https?:\/\//))),
  /** How long a pairing link stays valid. Default 600. */
  pairingTtlSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 86_400 }))),
  /** Records per direction before the channel key ratchets. Default 2^20. */
  rekeyEvery: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 2 ** 32 }))),
  /** How often an open device session re-reads its revocation written by another process. Default 30. */
  revocationCheckSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_600 }))),
  /**
   * Records per second the installation's relay socket may send before the rest queue on its side. Keep it under the relay
   * hub's `messagesPerSecond` (200 by default): a burst that trips that limit used to close the socket with 4108, dropping
   * every paired device and peer. Default 150.
   */
  linkRecordsPerSecond: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))),
  /** Records the installation's relay socket may send at once before it queues. Default 300, under the hub's burst of 400. */
  linkBurst: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))),
})
export type RelayOptions = typeof RelayOptions.Type
