import { makeKernel, type KernelShape, type Participant } from '@maocode/kernel'
import { Deferred, Effect, PubSub } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { federationPlugin } from './federation-plugin.ts'
import { startServer } from './server.ts'
import { openStore } from './store.ts'
import { type ThreadEvent, threadsLocalPlugin } from './threads-local-plugin.ts'

/** One independent installation: its own key, its own sqlite file, its own port, its own kernel. Nothing is shared. */
export const startInstallation = (options: { readonly databasePath: string }) =>
  Effect.gen(function* () {
    const store = yield* openStore(options.databasePath)
    const installation = yield* store.identity('installation')
    const events = yield* PubSub.unbounded<ThreadEvent>()
    const kernelReady = yield* Deferred.make<KernelShape>()
    const server = yield* startServer({ kernel: kernelReady, installation })
    const client = yield* HttpClient.HttpClient
    const kernel = yield* makeKernel([
      threadsLocalPlugin({ store, installation, events }),
      federationPlugin({ store, installation, url: server.url, events, client }),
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
  }).pipe(Effect.provide(FetchHttpClient.layer))

export type Installation = Effect.Success<ReturnType<typeof startInstallation>>
