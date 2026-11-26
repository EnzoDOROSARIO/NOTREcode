import { connect, type TransportClient } from '@maocode/transport/client'
import { Context, Deferred, Effect, Layer } from 'effect'

/**
 * The page's one transport connection, as a service the UI Bundles require. Every read and write in the app goes
 * through a kernel operation on it; the client reconnects on its own and resumes subscriptions from their cursors.
 */
export class KernelClient extends Context.Service<KernelClient, TransportClient>()('maocode/web/KernelClient') {}

/**
 * The same connection for a Foldkit Mount, which runs without services (`Mount.defineStream` requires none): the draft
 * editor binds its text field to a live document through it. Resolved once the page connected.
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
