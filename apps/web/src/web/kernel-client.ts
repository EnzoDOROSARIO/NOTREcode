import { connect, type TransportClient } from '@maocode/transport/client'
import { Context, Effect, Layer } from 'effect'

/**
 * The page's one transport connection, as a service the UI Bundles require. Every read and write in the app goes
 * through a kernel operation on it; the client reconnects on its own and resumes subscriptions from their cursors.
 */
export class KernelClient extends Context.Service<KernelClient, TransportClient>()('maocode/web/KernelClient') {}

/** The transport URL and token come from meta tags the dev entry injects; the browser socket is provided by the entry. */
export const kernelClientLayer = (options: { readonly url: string; readonly token: string }) =>
  Layer.effect(
    KernelClient,
    Effect.map(connect(options.url, { token: options.token }), client => KernelClient.of(client)),
  )
