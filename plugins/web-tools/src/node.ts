import { definePlugin } from '@notrecode/kernel/plugin'
import { HostHttpClient } from '@notrecode/runtime-contracts/host-http-client'
import { lazyDns } from '@notrecode/runtime-contracts/lazy-dns'
import { Secrets } from '@notrecode/runtime-contracts/secrets'
import { Effect, Layer, Option } from 'effect'
import { HttpClient } from 'effect/http'
import type { WebToolsConfig } from './config.ts'
import { webToolsPlugin } from './plugin.ts'

const nodeDns = lazyDns(() => import('@effect/platform-node/NodeDns').then(module => module.layer))

/**
 * The plugin on a Node host: provider keys are `secret:` references resolved server-side through `Secrets`, host names go
 * through the platform resolver for the address guard, and a fetch dials the address the guard approved (`node:http`
 * with a guarded lookup).
 */
export const nodeWebToolsPlugin = async (config: WebToolsConfig) => {
  const { layerNodeHttpOptions } = await import('@effect/platform-node/NodeHttpClient')
  const declared = webToolsPlugin({ config })
  return definePlugin({
    id: declared.id,
    version: declared.version,
    operations: declared.operations ?? [],
    setup: Effect.gen(function* () {
      const secrets = yield* Secrets
      const hostHttpClient = yield* Effect.serviceOption(HostHttpClient)
      return yield* webToolsPlugin({
        config,
        dns: nodeDns,
        ...(Option.isSome(hostHttpClient)
          ? { http: Layer.succeed(HttpClient.HttpClient, hostHttpClient.value) }
          : { pinnedHttp: lookup => layerNodeHttpOptions({ lookup }) }),
        resolveSecret: ref => secrets.resolve(ref),
      }).setup
    }),
  })
}
