import { connect, type TransportClient } from '@maocode/transport/client'
import { KernelClient } from '@maocode/web-plugin/client'
import { Deferred, Effect, Layer } from 'effect'

export { KernelClient } from '@maocode/web-plugin/client'

/**
 * The page's one connection, for the code that runs outside a service-provided fiber: the composer's shared-draft gate
 * and starter tasks (`views/composer-presence.ts`, `views/starter-tasks.ts`), the mention menu
 * (`views/mention-composer.ts`) and the entry's participant read build their own streams and take no `KernelClient`
 * requirement, so they await this instead. Resolved once the page connected.
 */
export const pageClient = Deferred.makeUnsafe<TransportClient>()

/** The transport URL and token come from meta tags the dev entry injects; the browser socket is provided by the entry. */
export const kernelClientLayer = (options: { readonly url: string; readonly token: string }) =>
  Layer.effect(
    KernelClient,
    connect(options.url, {
      token: options.token,
      client: { kind: 'web', name: 'maocode web', platform: navigator.platform.slice(0, 40) },
    }).pipe(
      Effect.tap(client => Deferred.succeed(pageClient, client)),
      Effect.map(client => KernelClient.of(client)),
    ),
  )
