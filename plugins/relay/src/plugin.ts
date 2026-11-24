import { loadInstallationIdentity } from '@maocode/federation'
import { type Contribution, contribute, contributeEach, CurrentInvocation, definePlugin } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { Duration, Effect, PubSub, Queue, Ref, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { SqlClient } from 'effect/sql'
import { relayCryptoLayer } from './channel.ts'
import type { RelayOptions } from './config.ts'
import {
  type Device,
  devicesList,
  devicesPair,
  devicesRevoke,
  devicesSelf,
  operations,
  type RelayEvent,
  RelayFailure,
  type RelayStatus,
  relayServe,
  relayStatus,
} from './contracts.ts'
import { installationAddress, runRelayHost } from './host.ts'
import { PairingLinks } from './link.ts'
import { terminalQr } from './qr.ts'
import { makeDeviceStore, migrations } from './store.ts'

export interface RelayPluginOptions extends RelayOptions {
  /** Expands exposure entries (`@default`, `@admin`) into operation ids; the runtime passes its `exposureOf`. */
  readonly expandExposure?: ((entries: ReadonlyArray<string>) => ReadonlyArray<string>) | undefined
}

/** How long a self-revoking device keeps its session so the answer is delivered; reconnects are refused from the start. */
const selfRevokeGrace = Duration.millis(200)

const whenLoaded = (contribution: Contribution) =>
  contributeEach({ select: operation => operation.id === contribution.operationId, build: () => contribution.spec })

const exposures = exposeTools({
  name: 'relay',
  entries: [
    { _tag: 'Tool', operation: devicesList.id },
    { _tag: 'Tool', operation: relayStatus.id },
    { _tag: 'Tool', operation: devicesPair.id },
    { _tag: 'Tool', operation: devicesSelf.id },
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

      const pair = (input: { readonly expose?: ReadonlyArray<string> | undefined; readonly ttlSeconds?: number | undefined }) =>
        Effect.gen(function* () {
          if (options.url === undefined) return yield* notConfigured('url')
          if (options.appUrl === undefined) return yield* notConfigured('appUrl')
          const expose = input.expose ?? ['@default']
          const ttlSeconds = input.ttlSeconds ?? options.pairingTtlSeconds ?? 600
          const pending = yield* store.createPairing({ expose, ttlMs: ttlSeconds * 1_000 }).pipe(withCrypto)
          const link = PairingLinks.format(options.appUrl, {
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
              if (device === undefined || device.revokedAt !== null)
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
                connection: yield* Ref.get(connection),
                sessions: yield* Ref.get(sessions),
                devices: counts.devices,
                pendingPairings: counts.pairings,
              }
              return status
            }),
        }),
        contribute(relayServe).impl({ name: 'host', strength: 'default', run: serve }),
        whenLoaded(exposures),
      ]
    }),
  })
