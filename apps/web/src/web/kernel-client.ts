import { connect } from '@maocode/transport/client'
import { KernelClient } from '@maocode/web-plugin/client'
import { Effect, Layer } from 'effect'

export { KernelClient } from '@maocode/web-plugin/client'

/** The transport URL and token come from meta tags the dev entry injects; the browser socket is provided by the entry. */
export const kernelClientLayer = (options: { readonly url: string; readonly token: string }) =>
  Layer.effect(
    KernelClient,
    connect(options.url, {
      token: options.token,
      client: { kind: 'web', name: 'maocode web', platform: navigator.platform.slice(0, 40) },
    }).pipe(Effect.map(client => KernelClient.of(client))),
  )
