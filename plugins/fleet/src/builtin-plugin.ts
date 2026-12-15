import { definePlugin } from '@notrecode/kernel/plugin'
import { RuntimeLocations } from '@notrecode/runtime-contracts/profile'
import { Effect, Option } from 'effect'
import { fleetOperations, hostedFleetPlugin } from './plugin.ts'
import type { FleetSettings } from './settings.ts'

/**
 * The `fleet` built-in entry's plugin: the hosted coordinator, keeping its rejoin tokens in the installation's data
 * directory (`RuntimeLocations`), so a restart of `notre serve` admits its workers again.
 */
export const fleetBuiltinPlugin = (settings: FleetSettings) =>
  definePlugin({
    id: 'fleet',
    version: '1.0.0',
    operations: fleetOperations,
    setup: Effect.gen(function* () {
      const locations = Option.flatMap(yield* Effect.serviceOption(RuntimeLocations), Option.fromNullishOr)
      const stateDirectory = Option.getOrUndefined(Option.map(locations, each => each.dataDir))

      return yield* hostedFleetPlugin({ ...settings, stateDirectory }).setup
    }),
  })
