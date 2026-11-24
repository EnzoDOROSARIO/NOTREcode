import { type ParticipantKind, type Plugin, makeKernel } from '@maocode/kernel'
import { migrate } from '@maocode/storage-sqlite'
import { node } from '@maocode/storage-sqlite/node'
import { threadsPlugin } from '@maocode/threads'
import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import { Context, Effect, type FileSystem, Layer, type Path, PubSub, type Scope } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import type { HttpClient } from 'effect/http'
import type { ChildProcessSpawner } from 'effect/process'
import { FetchHttpClient } from 'effect/http'
import { SqlClient } from 'effect/sql'
import { identitiesEnsure, type SignedHostRecord } from './contracts.ts'
import { KeyIdentities } from './identity.ts'
import { nodeFederationLayer } from './platform.ts'
import { type FederationOptions, makeFederationPlugin } from './plugin.ts'
import { bindFederationServer } from './server.ts'
import { FederationEvents, LocalInstallation, layerFederationEvents } from './services.ts'
import { installationIdentity, makeFederationStore, migrations } from './store.ts'

export interface InstallationOptions {
  readonly databasePath: string
  readonly port?: number | undefined
  readonly host?: string | undefined
  /** How far a signed request's `issuedAt` may drift. Defaults to 60 seconds. */
  readonly requestWindowMs?: number | undefined
  /** Federation's own options (redaction). */
  readonly federation?: FederationOptions | undefined
  /** More plugins in the installation kernel (runs, a fleet coordinator, a plugin sharing its own peer operations). */
  readonly plugins?: ReadonlyArray<Plugin<InstallationServices>> | undefined
}

/** What an extra plugin's setup may require from `startInstallation`. */
export type InstallationServices =
  | SqlClient.SqlClient
  | KeyIdentities
  | LocalInstallation
  | FederationEvents
  | HttpClient.HttpClient
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | ChildProcessSpawner.ChildProcessSpawner

/**
 * One independent installation on Node: its own sqlite file, its own Ed25519 installation key, its own loopback port,
 * its own kernel with `@maocode/threads` and this plugin. Nothing is shared with another installation.
 *
 * Tests and single-process deployments use it directly; a real entry point composes the same pieces (bind the port,
 * load the installation identity, then create the kernel with `LocalInstallation` and `FederationEvents`).
 */
export const startInstallation = Effect.fn('federation installation')(function* (options: InstallationOptions) {
  const context = yield* Layer.build(node({ filename: options.databasePath }))
  const sql = Context.get(context, SqlClient.SqlClient)

  const program = Effect.gen(function* () {
    yield* migrate({ plugin: 'federation', migrations })
    const identities = yield* KeyIdentities
    const store = makeFederationStore({ sql, identities })
    const installation = yield* installationIdentity(store)
    const server = yield* bindFederationServer({ port: options.port, host: options.host })
    // audit-justified unbounded-queue: one record per owner-signed thread move; rare by construction
    const moved = yield* PubSub.unbounded<SignedHostRecord>()
    const events = { moved }
    const kernel = yield* makeKernel([threadsPlugin, makeFederationPlugin(options.federation), ...(options.plugins ?? [])]).pipe(
      Effect.provideService(LocalInstallation, { identity: installation, url: server.url }),
      Effect.provideService(FederationEvents, events),
    )
    yield* server.serve({ kernel, identities, installation, events, requestWindowMs: options.requestWindowMs })

    /** A participant whose key lives here. Its did is portable: it does not name this installation. */
    const participant = (name: string, kind: ParticipantKind = 'human') =>
      Effect.map(kernel.invoke(identitiesEnsure, { name }), created => ({ id: created.did, kind, installation: installation.did }))

    /** The participant's private key, for signing signed requests directly (tests, protocol clients). Never send it anywhere. */
    const signer = (name: string) => store.identity(`participant:${name}`)

    return {
      did: installation.did,
      url: server.url,
      kernel,
      identity: installation,
      databasePath: options.databasePath,
      participant,
      signer,
    }
  })

  return yield* program.pipe(Effect.provideContext(context), Effect.provide(nodeFederationLayer))
})

export type Installation = Effect.Success<ReturnType<typeof startInstallation>>

/** The scope requirement is explicit so callers know the installation lives until their scope closes. */
export type InstallationScope = Scope.Scope

export interface FederatedInstallationOptions {
  /** The URL peers reach this installation at, as host records and invitations carry it. */
  readonly url: string
}

/**
 * The services `federationPlugin` needs inside a larger composition root (the runtime's server profile): the installation
 * key (created on first boot), the URL peers reach it at and the in-process move feed. It opens no port of its own; the
 * host mounts `makeFederationApp` next to its transport. Needs `SqlClient` from the caller, so the installation keeps one
 * database connection for its whole life.
 */
export const layerFederatedInstallation = (options: FederatedInstallationOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const identities = yield* KeyIdentities
      yield* migrate({ plugin: 'federation', migrations })
      const store = makeFederationStore({ sql, identities })
      const identity = yield* installationIdentity(store)
      return Layer.mergeAll(Layer.succeed(LocalInstallation, { identity, url: options.url }), layerFederationEvents)
    }),
  ).pipe(Layer.provideMerge(Layer.mergeAll(KeyIdentities.layer.pipe(Layer.provide(NodeCrypto.layer)), FetchHttpClient.layer, NodeCrypto.layerSecureRandom)))
