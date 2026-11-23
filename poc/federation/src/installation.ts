import { makeKernel, type KernelShape, type Participant } from '@maocode/kernel'
import { Deferred, Effect, PubSub } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { HttpClient } from 'effect/http'
import { federationPlugin } from './federation-plugin.ts'
import { KeyIdentities } from './identity.ts'
import { startServer } from './server.ts'
import { openStore } from './store.ts'
import { type ThreadEvent, threadsLocalPlugin } from './threads-local-plugin.ts'

/**
 * One independent installation: its own key, its own sqlite file, its own port, its own kernel. Nothing is shared.
 * Platform services (`KeyIdentities`, `SecureRandom`, `HttpClient`) come from the entry point: see `NodeFederationLayer`.
 */
export const startInstallation = (options: { readonly databasePath: string }) =>
  Effect.gen(function* () {
    const identities = yield* KeyIdentities
    const random = yield* SecureRandom.SecureRandom
    const store = yield* openStore(options.databasePath)
    const installation = yield* store.identity('installation')
    const events = yield* PubSub.unbounded<ThreadEvent>()
    const kernelReady = yield* Deferred.make<KernelShape>()
    const server = yield* startServer({ kernel: kernelReady, installation, identities })
    const client = yield* HttpClient.HttpClient
    const kernel = yield* makeKernel([
      threadsLocalPlugin({ store, installation, events, random }),
      federationPlugin({ store, installation, url: server.url, events, client, identities, random }),
    ])
    yield* Deferred.succeed(kernelReady, kernel)
    return {
      did: installation.did,
      url: server.url,
      kernel,
      store,
      /** A participant whose key lives on this installation. Its did is portable: it does not name the installation. */
      participant: (name: string) =>
        Effect.map(store.identity(`participant:${name}`), (identity): Participant => ({ id: identity.did, kind: 'human', installation: installation.did })),
    }
  })

export type Installation = Effect.Success<ReturnType<typeof startInstallation>>
