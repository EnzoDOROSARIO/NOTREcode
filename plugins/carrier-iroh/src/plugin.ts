import { definePlugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { makeIrohCarrier } from './carrier.ts'
import { IrohOptions } from './config.ts'

export interface CarrierIrohPluginOptions extends IrohOptions {}

/**
 * The `carrier-iroh` built-in: an opt-in carrier of the path ladder, off by default like the relay because iroh contacts a
 * third party's relay for hole punching. Its capability is the `IrohCarrier` service (`irohCarrierLayer`), read by a
 * consumer that races carriers and falls back when it is absent; the entry that adds this built-in provides that layer.
 *
 * Setup binds nothing: it decodes the config and probes the binding once, so a boot on a platform with no prebuild (Intel
 * Macs) logs the carrier absent and the generation still loads, which is what "report iroh unavailable and fall back"
 * needs. Binding an endpoint is `IrohCarrier.listen`, done per session.
 */
export const carrierIrohPlugin = (options: CarrierIrohPluginOptions = {}) =>
  definePlugin({
    id: 'carrier-iroh',
    version: '0.1.0',
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(IrohOptions)(options)
      const carriers = makeIrohCarrier({ settings })
      const available = yield* carriers.available
      yield* Effect.logDebug('carrier-iroh', {
        available,
        relays: carriers.settings.relays === 'n0' ? 'n0' : carriers.settings.relays === 'off' ? 'off' : `${carriers.settings.relays.urls.length} relay(s)`,
        bindAddr: carriers.settings.bindAddr,
      })
      return []
    }),
  })
