import { definePlugin } from '@notrecode/kernel/plugin'
import { FederationMount } from '@notrecode/runtime-contracts/services'
import { RuntimeServerAddress } from '@notrecode/runtime-contracts/services'
import { Context, Effect, Layer, Option, Ref, Schema } from 'effect'
import { KeyIdentities } from './identity.ts'
import { layerFederatedInstallation } from './node.ts'
import { federationPlugin, makeFederationPlugin } from './plugin.ts'
import { makeFederationApp } from './server.ts'
import { FederationEvents, FederationPeerClient, LocalInstallation } from './services.ts'
import type { FederationSettings } from './settings.ts'

class FederationAddressUnfixed extends Schema.TaggedError<FederationAddressUnfixed>()('FederationAddressUnfixed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const addressHint =
  'Set server.port to the fixed port the transport binds, or plugins.builtin.federation.config.publicUrl to the URL peers reach this installation at.'

/**
 * The URL peers reach this installation at: `publicUrl`, else the server's address. Peers reach a federated installation
 * by the URL in its host records, so a moving port or a wildcard host fails with the setting to fix.
 */
export const federationPublicUrl = Effect.fn('federation public url')(function* (settings: FederationSettings) {
  if (settings.publicUrl !== undefined) return settings.publicUrl
  const address = yield* Effect.serviceOption(RuntimeServerAddress)
  if (Option.isNone(address))
    return yield* new FederationAddressUnfixed({ message: 'federation needs the URL peers reach this installation at', hint: addressHint })
  const server = address.value
  if (server.port === 0 || server.host === '0.0.0.0' || server.host === '::')
    return yield* new FederationAddressUnfixed({
      message: `federation needs a fixed, reachable address, but server is ${server.host}:${server.port}`,
      hint: addressHint,
    })

  return `http://${server.host}:${server.port}`
})

/**
 * The `federation` built-in entry's plugin: ensures the installation identity (created on first boot), sets up the
 * federation operations, and hands the peer-facing app to the server profile (`FederationMount`). The identity lives
 * exactly as long as the generation, like every other plugin resource.
 */
export const hostedFederationPlugin = (settings: FederationSettings) =>
  definePlugin({
    id: federationPlugin.id,
    version: federationPlugin.version,
    operations: federationPlugin.operations ?? [],
    setup: Effect.gen(function* () {
      const url = yield* federationPublicUrl(settings)
      const peerHttpClient = Option.getOrUndefined(yield* Effect.serviceOption(FederationPeerClient))
      const services = yield* Layer.build(layerFederatedInstallation({ url, peerHttpClient }))
      const contributions = yield* Effect.provideContext(
        makeFederationPlugin({ redaction: settings.redaction, peerTimeoutMs: settings.peerTimeoutMs }).setup,
        services,
      )
      const installation = Context.get(services, LocalInstallation)
      const identities = Context.get(services, KeyIdentities)
      const events = Context.get(services, FederationEvents)
      const mount = yield* Effect.serviceOption(FederationMount)
      if (Option.isSome(mount))
        yield* Ref.set(
          mount.value,
          Option.some(kernel => makeFederationApp({ kernel, identities, installation: installation.identity, events })),
        )

      return contributions
    }),
  })
