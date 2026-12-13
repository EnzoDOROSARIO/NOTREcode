import { definePlugin } from '@notrecode/kernel/plugin'
import { Secrets } from '@notrecode/runtime-contracts/secrets'
import { Effect, Option } from 'effect'
import { microvmCloudPlugin } from './cloud.ts'
import type { MicrovmCloudOptions, MicrovmSettings } from './options.ts'
import { microvmComputePlugin } from './plugin.ts'

/** Provider `microvm-cloud`: its API key stays a `secret:ALIAS`, resolved per call by the runtime's `Secrets`. */
const cloudBuiltinPlugin = (options: MicrovmCloudOptions) =>
  definePlugin({
    id: 'compute-microvm-cloud',
    version: '0.1.0',
    setup: Effect.gen(function* () {
      const secrets = yield* Effect.serviceOption(Secrets)
      const resolveSecret = Option.getOrUndefined(Option.map(secrets, each => (ref: string) => each.resolve(ref)))
      return yield* microvmCloudPlugin({ ...options, resolveSecret }).setup
    }),
  })

/** The `compute-microvm` built-in entry's plugins: the host provider, and the cloud provider when `cloud` is set. */
export const microvmBuiltinPlugins = (settings: MicrovmSettings) => {
  const { cloud, ...hosts } = settings
  return cloud === undefined ? [microvmComputePlugin(hosts)] : [microvmComputePlugin(hosts), cloudBuiltinPlugin(cloud)]
}
