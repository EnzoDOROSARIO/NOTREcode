import { Component } from '@effect/ui'
import { Effect, Layer, Stream } from 'effect'
import type { TransportClient } from '@maocode/transport/client'
import { isNotExposed } from '@maocode/web-plugin/client'
import type { IslandModule } from '@maocode/web-plugin'
import { KernelClient } from '../kernel-client.ts'
import type { ShellBodyRequirements } from './shell-layout.ts'

/** The page's connection, telling `onRefused` of each call the transport refused as not exposed to this page. */
const reportingNotExposed = (options: { readonly client: TransportClient; readonly onRefused: () => void }): TransportClient => {
  const client = options.client
  const refused = (error: unknown) => (isNotExposed(error) ? Effect.sync(options.onRefused) : Effect.void)
  return {
    ...client,
    invoke: (operation, input, request) => client.invoke(operation, input, request).pipe(Effect.tapError(refused)),
    invokeById: (operation, input, request) => client.invokeById(operation, input, request).pipe(Effect.tapError(refused)),
    stream: (operation, input, stream) => client.stream(operation, input, stream).pipe(Stream.tapError(error => refused(error))),
  }
}

/**
 * A plugin's slot item whose read this page's credential is not exposed to (a guest's page, a narrowed token) has
 * nothing to show this person, and retrying cannot change that: the item leaves its slot until the next connection
 * registers it again, instead of drawing a refusal row in every thread's dock and header. A panel the person opened keeps
 * its refusal, and any other failure is still the item's own to show.
 */
export const hiddenWhenNotExposed = <Events>(options: {
  readonly island: IslandModule<Events, ShellBodyRequirements>
  readonly hide: () => void
}): IslandModule<Events, ShellBodyRequirements> => ({
  ...options.island,
  component: options.island.component.pipe(
    Component.provide([
      Layer.effect(
        KernelClient,
        KernelClient.use(client => Effect.succeed(KernelClient.of(reportingNotExposed({ client, onRefused: options.hide })))),
      ),
    ]),
  ),
})
