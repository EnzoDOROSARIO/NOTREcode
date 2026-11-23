import { makeKernel, type Participant } from '@maocode/kernel'
import { Effect, PubSub } from 'effect'
import { federationPlugin } from './federation-plugin.ts'
import { bindServer } from './server.ts'
import { LocalInstallation, type ThreadEvent, ThreadEvents, ThreadStore } from './services.ts'
import { openStore } from './store.ts'
import { threadsLocalPlugin } from './threads-local-plugin.ts'

/**
 * One independent installation: its own key, its own sqlite file, its own port, its own kernel. Nothing is shared.
 * Platform services (`KeyIdentities`, `SecureRandom`, `HttpClient`) come from the entry point: see `NodeFederationLayer`.
 */
export const startInstallation = (options: { readonly databasePath: string }) =>
  Effect.gen(function* () {
    const store = yield* openStore(options.databasePath)
    const installation = yield* store.identity('installation')
    const server = yield* bindServer
    const kernel = yield* makeKernel([threadsLocalPlugin, federationPlugin]).pipe(
      Effect.provideService(ThreadStore, store),
      Effect.provideService(LocalInstallation, { identity: installation, url: server.url }),
      Effect.provideService(ThreadEvents, yield* PubSub.unbounded<ThreadEvent>()),
    )
    yield* server.serve({ kernel, installation })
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
