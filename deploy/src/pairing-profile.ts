import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { PairingFailure, pairingOffer } from '@notrecode/pairing/contracts'
import { pairingPlugin } from '@notrecode/pairing/plugin'
import { relayCryptoLayer } from '@notrecode/relay/channel'
import { devicesList, devicesRevoke, RelayFailure } from '@notrecode/relay/contracts'
import { installationAddress } from '@notrecode/relay/host'
import { relayPairingMethods } from '@notrecode/relay/pairing-methods'
import { Clock, Duration, Effect, FiberHandle, Layer, Ref, Schedule } from 'effect'
import type { SqlClient } from 'effect/sql'
import { makePairingHost } from './pairing-host.ts'
import { type RelayBinding, relaySocketLayer } from './relay-socket.ts'

/**
 * Pairing as an opt-in of this deployment profile: off unless `NOTRECODE_PAIRING` is `on`. Turned on, the object runs
 * the relay plugin's device store on its own SQLite, offers the `code` method of the portable pairing plugin, and lets
 * its owner list and revoke the devices it paired. A paired device then calls the Worker over HTTP with its own
 * credential (`./device-auth.ts`), reaching at most the profile's thread operations.
 *
 * The object is the installation side of its own relay room only while an offer is open: a `code` offer opens the host
 * socket through the `RELAY` binding and keeps it until the last open offer expires, so an idle object holds no socket.
 */
export interface PairingProfileEnv {
  readonly NOTRECODE_PAIRING?: string | undefined
  /** This Worker's public relay address (`wss://<worker host>`): what an offer tells a joiner to dial. */
  readonly NOTRECODE_RELAY_URL?: string | undefined
}

/** What the owner's token reaches once pairing is on. Devices never reach these (`./device-auth.ts` caps them). */
export const pairingExposedOperations: ReadonlyArray<string> = [
  'pairing.methods',
  'pairing.offer',
  'pairing.requests',
  'pairing.decide',
  devicesList.id,
  devicesRevoke.id,
]

export const pairingEnabled = (env: PairingProfileEnv): boolean => (env.NOTRECODE_PAIRING ?? '').trim().toLowerCase() === 'on'

const notOffered = new PairingFailure({
  message: 'this deployment offers pairing by code only',
  hint: 'Offer with `notre pairing offer code` against this Worker, then compare the code on both sides.',
})

const stored = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.mapError(effect, error => new RelayFailure({ message: error.message, hint: 'Try again; if it keeps failing, redeploy the Worker.' }))

export interface WorkerPairingOptions {
  /** `NOTRECODE_RELAY_URL`, or `undefined`: offers then answer that the relay address is not set. */
  readonly relay: string | undefined
  readonly binding: RelayBinding
  /** How often `pairing.watch` re-reads an offer. Default 1 s. */
  readonly check?: Duration.Input | undefined
  /** How the host socket redials while an offer is open. Default the relay host's own. */
  readonly reconnect?: Schedule.Schedule<unknown> | undefined
}

/** The store, the `code` method and the device readers on the object's SQLite, as one plugin. */
const devicesPlugin = (options: WorkerPairingOptions): Plugin<SqlClient.SqlClient> => {
  const services = Layer.mergeAll(relayCryptoLayer, relaySocketLayer(options.binding))
  return definePlugin({
    id: 'deploy-pairing',
    version: '1.0.0',
    operations: [devicesList, devicesRevoke],
    setup: Effect.gen(function* () {
      const host = yield* makePairingHost({ relay: options.relay ?? '', reconnect: options.reconnect })
      const { rendezvous } = yield* installationAddress(host.identity)
      // Until when the host socket stays open: the latest expiry of an offer minted on this instance.
      const openUntil = yield* Ref.make(0)
      const holder = yield* FiberHandle.make<void, never>()
      const untilClosed: Effect.Effect<void> = Effect.suspend(() =>
        Effect.gen(function* () {
          const left = (yield* Ref.get(openUntil)) - (yield* Clock.currentTimeMillis)
          if (left <= 0) return
          yield* Effect.sleep(Duration.millis(left))
          yield* untilClosed
        }),
      )
      const keepOpen = (expiresAt: number) =>
        Effect.gen(function* () {
          yield* Ref.update(openUntil, at => Math.max(at, expiresAt))
          const kernel = yield* Kernel
          const hold = Effect.raceFirst(
            host.run(() => Effect.void),
            untilClosed,
          ).pipe(Effect.provideService(Kernel, kernel), Effect.provide(services), Effect.ignore)
          yield* FiberHandle.run(holder, hold, { onlyIfMissing: true })
        })

      return [
        ...relayPairingMethods({
          url: options.relay,
          appUrl: undefined,
          identity: host.identity,
          rendezvous,
          store: host.store,
          directReaches: Effect.succeed([]),
          carriers: Effect.succeed([]),
          mintLink: () => Effect.fail(notOffered),
          check: options.check ?? Duration.seconds(1),
        }),
        contribute(pairingOffer).observe({
          name: 'host-socket',
          tap: event =>
            event._tag === 'Succeeded' && event.input.method === 'code' && options.relay !== undefined ? keepOpen(event.output.expiresAt) : Effect.void,
        }),
        contribute(devicesList).impl({
          name: 'deploy',
          strength: 'default',
          run: input => Effect.map(stored(host.store.list(input.includeRevoked ?? false)), devices => ({ devices })),
        }),
        contribute(devicesRevoke).impl({
          name: 'deploy',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const before = yield* stored(host.store.byId(input.id))
              if (before === undefined)
                return yield* new RelayFailure({
                  message: `no device ${input.id}`,
                  hint: 'List the paired devices with devices.list and pass one of their ids.',
                })
              // Through the host, so the device's open relay session closes now, not at the next re-read.
              yield* stored(host.revoke(input.id))

              return (yield* stored(host.store.byId(input.id))) ?? before
            }),
        }),
      ]
    }).pipe(Effect.provide(services)),
  })
}

/** The plugins pairing adds to the profile: the portable contracts and this deployment's store and method. */
export const workerPairingPlugins = (options: WorkerPairingOptions): ReadonlyArray<Plugin<SqlClient.SqlClient>> => [pairingPlugin(), devicesPlugin(options)]
