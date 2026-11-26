import { FederationEvents, KeyIdentities, loadInstallationIdentity, LocalInstallation, makeFederationApp } from '@maocode/federation'
import { contribute, contributeEach, CurrentInvocation, definePlugin, Kernel, Verdict, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { Clock, Duration, Effect, Option, PubSub, Queue, Ref, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { SqlClient } from 'effect/sql'
import { relayCryptoLayer } from './channel.ts'
import { pairDevice } from './client.ts'
import { RelayPeerApp, type RelayOptions } from './config.ts'
import {
  type Device,
  devicesList,
  devicesPair,
  devicesRevoke,
  devicesSelf,
  operations,
  type RelayEvent,
  RelayFailure,
  relayPair,
  type RelayStatus,
  relayServe,
  relayStatus,
} from './contracts.ts'
import { installationAddress, runRelayHost } from './host.ts'
import { PairingLinks } from './link.ts'
import { type PeerApp, PeerUrls } from './peer.ts'
import { terminalQr } from './qr.ts'
import { makeDeviceStore, isDeviceExpired, migrations } from './store.ts'

export interface RelayPluginOptions extends RelayOptions {
  /** Expands exposure entries (`@default`, `@admin`) into operation ids; the runtime passes its `exposureOf`. */
  readonly expandExposure?: ((entries: ReadonlyArray<string>) => ReadonlyArray<string>) | undefined
}

/** How long a self-revoking device keeps its session so the answer is delivered; reconnects are refused from the start. */
const selfRevokeGrace = Duration.millis(200)

const exposures = exposeTools({
  name: 'relay',
  entries: [
    { _tag: 'Tool', operation: devicesList.id },
    { _tag: 'Tool', operation: relayStatus.id },
    { _tag: 'Tool', operation: devicesPair.id },
    { _tag: 'Tool', operation: devicesSelf.id },
    { _tag: 'Tool', operation: relayPair.id },
    { _tag: 'Tool', operation: devicesRevoke.id, destructive: true },
  ],
})

const notConfigured = (key: 'url' | 'appUrl') =>
  new RelayFailure({
    message: `relay.${key} is not set`,
    hint:
      key === 'url'
        ? 'Set plugins.builtin.relay.config.url to the relay WebSocket URL (mao config set relay.url wss://relay.example.com).'
        : 'Set plugins.builtin.relay.config.appUrl to the web app a phone opens (mao config set relay.appUrl https://app.example.com/).',
  })

/** The base of a peer pairing link: `relay.pair` reads its fragment; no page opens it. */
const peerLinkBase = 'mao-relay-pair:'

/**
 * Phone access through an end-to-end encrypted relay, keyed by the installation's did:key (the same key federation
 * uses). Setup needs `SqlClient`; `relay.serve` (the server profile runs it) also needs a global `WebSocket`.
 */
export const relayPlugin = (options: RelayPluginOptions = {}) =>
  definePlugin({
    id: 'relay',
    version: '0.1.0',
    operations: [...operations],
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'relay', migrations })
      const store = makeDeviceStore(sql)
      const identity = yield* loadInstallationIdentity.pipe(Effect.provide(relayCryptoLayer))
      const address = yield* installationAddress(identity).pipe(Effect.provide(relayCryptoLayer))
      // Revocations are rare and each open session filters its own id; a slow reader only loses older ids, which the periodic check still catches.
      const revoked = yield* PubSub.sliding<string>(256)
      const sessions = yield* Ref.make(0)
      const connection = yield* Ref.make<RelayStatus['connection']>(null)
      const expand = options.expandExposure ?? (entries => entries)
      const exposureOf = (device: Device) => new Set(expand(device.expose))
      const withCrypto = Effect.provide(relayCryptoLayer)
      /**
       * Every call from a paired device re-reads its row. That enforces the pairing's lifetime per call instead of only at
       * the next session check, and it keeps run approvals an owner-granted capability: the device started the run whose
       * action is parked, so approving it would decide its own request. A rejection stays allowed: refusing a call grants
       * nothing.
       */
      const devicePolicy = contributeEach({
        select: () => true,
        build: operation => ({
          phase: 'admit',
          name: 'paired-device',
          guard: () =>
            Effect.gen(function* () {
              const caller = (yield* CurrentInvocation).participant.id
              // Only a paired device runs as a did:key; a local caller, an agent or a federation peer never matches a row.
              if (!caller.startsWith('did:key:')) return Verdict.allow
              // A guard that cannot read its row must not wave the call through: fail closed with a recovery hint.
              const lookup = yield* Effect.result(store.byDid(caller))
              if (lookup._tag === 'Failure') return Verdict.deny(`${lookup.failure.message}; ask the owner to check mao devices list`)
              const device = lookup.success
              if (device === undefined) return Verdict.allow
              if (device.revokedAt !== null) return Verdict.deny('this device was revoked; pair it again with mao pair')
              if (isDeviceExpired(device, yield* Clock.currentTimeMillis))
                return Verdict.deny("this device's access expired; the owner pairs it again with mao pair (--expires sets the lifetime)")
              if (operation.id !== 'runs.approve' || device.approve) return Verdict.allow
              return Verdict.deny(
                'this device may not approve runs: only the owner grants that, with mao pair --approve; until then a person on the installation approves it (mao runs approve <run>)',
              )
            }),
        }),
      })
      // With federation in this kernel's services, paired installations reach its peer app over `http` channels.
      const federation = Option.all({
        local: yield* Effect.serviceOption(LocalInstallation),
        events: yield* Effect.serviceOption(FederationEvents),
        identities: yield* Effect.serviceOption(KeyIdentities),
      })
      const hosted = yield* Effect.serviceOption(RelayPeerApp)
      const peerApp: Effect.Effect<Option.Option<PeerApp>, never, Kernel> = Effect.flatMap(Effect.service(Kernel), kernel =>
        Option.match(federation, {
          onSome: services =>
            Effect.succeed(
              Option.some<PeerApp>(
                makeFederationApp({ kernel, identities: services.identities, installation: services.local.identity, events: services.events }),
              ),
            ),
          onNone: () => Option.match(hosted, { onNone: () => Effect.succeed(Option.none()), onSome: service => service.app(kernel) }),
        }),
      )

      const pair = (input: {
        readonly expose?: ReadonlyArray<string> | undefined
        readonly ttlSeconds?: number | undefined
        readonly deviceTtlSeconds?: number | undefined
        readonly approve?: boolean | undefined
        readonly peer?: boolean | undefined
      }) =>
        Effect.gen(function* () {
          if (options.url === undefined) return yield* notConfigured('url')
          const peer = input.peer === true
          const appUrl = peer ? peerLinkBase : options.appUrl
          if (appUrl === undefined) return yield* notConfigured('appUrl')
          const expose = input.expose ?? (peer ? [] : ['@default'])
          const ttlSeconds = input.ttlSeconds ?? options.pairingTtlSeconds ?? 600
          // Peer pairings are another installation joining the federation: their device row is this installation's own
          // key, so neither a lifetime nor an approval grant applies.
          const deviceTtl = peer ? undefined : input.deviceTtlSeconds
          const approve = peer ? false : input.approve === true
          const pending = yield* store
            .createPairing({ expose, ttlMs: ttlSeconds * 1_000, deviceTtlMs: deviceTtl === undefined ? null : deviceTtl * 1_000, approve })
            .pipe(withCrypto)
          const link = PairingLinks.format(appUrl, {
            relay: options.url,
            rendezvous: address.rendezvous,
            installation: identity.did,
            pairing: pending.id,
            secret: pending.secret,
          })
          return {
            id: pending.id,
            link,
            qr: terminalQr(link),
            expiresAt: pending.expiresAt,
            relay: options.url,
            rendezvous: address.rendezvous,
            installation: identity.did,
            expose,
            deviceExpiresAt: pending.deviceExpiresAt,
            approve: pending.approve,
          }
        })

      const pairPeer = (input: { readonly link: string; readonly name?: string | undefined }) =>
        Effect.gen(function* () {
          const link = PairingLinks.parse(input.link)
          if (Option.isNone(link))
            return yield* new RelayFailure({
              message: 'this is not a relay pairing link',
              hint: 'Run mao devices pair --peer on the other installation and pass the whole link it prints.',
            })
          const paired = yield* pairDevice({ link: link.value, name: input.name ?? `installation ${identity.did.slice(-8)}`, device: identity }).pipe(
            withCrypto,
            Effect.provide(Socket.layerWebSocketConstructorGlobal),
            Effect.mapError(
              error =>
                new RelayFailure({
                  message: `pairing through ${link.value.relay} failed: ${error.message}`,
                  hint:
                    error._tag === 'ChannelError'
                      ? error.hint
                      : 'Check that the relay in the link is reachable from here, then mint a fresh link with mao devices pair --peer on the other installation.',
                }),
            ),
          )
          return {
            installation: paired.installation,
            url: PeerUrls.format({ relay: link.value.relay, rendezvous: link.value.rendezvous, installation: paired.installation }),
            deviceId: paired.deviceId,
          }
        })

      const serve = () =>
        Stream.unwrap(
          Effect.gen(function* () {
            const relay = options.url
            if (relay === undefined) return Stream.fail(notConfigured('url'))
            // Connection changes only; a consumer that falls behind needs the latest ones, not the history.
            const events = yield* Queue.sliding<RelayEvent>(64)
            const emit = (event: RelayEvent) =>
              Effect.andThen(
                Ref.set(connection, event._tag === 'Connected' ? 'connected' : event._tag === 'Connecting' ? 'connecting' : 'reconnecting'),
                Queue.offer(events, event),
              )
            yield* runRelayHost(
              {
                relay,
                identity,
                store,
                exposureOf,
                revoked,
                sessions,
                rekeyEvery: options.rekeyEvery,
                revocationCheck: Duration.seconds(options.revocationCheckSeconds ?? 30),
                peerApp: yield* peerApp,
              },
              emit,
            ).pipe(
              Effect.provide(relayCryptoLayer),
              Effect.provide(Socket.layerWebSocketConstructorGlobal),
              Effect.ensuring(Ref.set(connection, null)),
              Effect.forkScoped,
            )
            return Stream.fromQueue(events)
          }),
        )

      return [
        contribute(devicesPair).impl({ name: 'sqlite', strength: 'default', run: pair }),
        contribute(devicesList).impl({
          name: 'sqlite',
          strength: 'default',
          run: input => Effect.map(store.list(input.includeRevoked ?? false), devices => ({ devices })),
        }),
        contribute(devicesRevoke).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const before = yield* store.byId(input.id)
              if (before === undefined)
                return yield* new RelayFailure({
                  message: `no device ${input.id}`,
                  hint: 'List paired devices with mao devices list and pass one of their ids.',
                })
              yield* store.revoke(input.id)
              yield* PubSub.publish(revoked, input.id)
              const after = yield* store.byId(input.id)
              return after ?? before
            }),
        }),
        contribute(devicesSelf).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              // A device's calls run as its did (the relay host authenticates its token to it).
              const caller = (yield* CurrentInvocation).participant.id
              const device = yield* store.byDid(caller)
              if (device === undefined || device.revokedAt !== null || isDeviceExpired(device, yield* Clock.currentTimeMillis))
                return yield* new RelayFailure({
                  message: `${caller} is not a paired device`,
                  hint: 'Call devices.self from a phone paired with mao pair; on this installation use mao devices list.',
                })
              if (input.revoke !== true) return device
              yield* store.revoke(device.id)
              // The calling session is the one that closes: give this answer a moment to reach the device first.
              yield* Effect.forkDetach(Effect.andThen(Effect.sleep(selfRevokeGrace), PubSub.publish(revoked, device.id)))
              return (yield* store.byId(device.id)) ?? device
            }),
        }),
        contribute(relayStatus).impl({
          name: 'sqlite',
          strength: 'default',
          run: () =>
            Effect.gen(function* () {
              const counts = yield* store.counts
              const status: RelayStatus = {
                relay: options.url ?? null,
                rendezvous: address.rendezvous,
                installation: identity.did,
                peerUrl: options.url === undefined ? null : PeerUrls.format({ relay: options.url, rendezvous: address.rendezvous, installation: identity.did }),
                connection: yield* Ref.get(connection),
                sessions: yield* Ref.get(sessions),
                devices: counts.devices,
                pendingPairings: counts.pairings,
              }
              return status
            }),
        }),
        contribute(relayServe).impl({ name: 'host', strength: 'default', run: serve }),
        contribute(relayPair).impl({ name: 'channel', strength: 'default', run: pairPeer }),
        devicePolicy,
        whenLoaded(exposures),
      ]
    }),
  })
