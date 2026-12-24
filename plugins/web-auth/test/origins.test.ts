import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { WebFailure, webListenOnLan, webOrigins } from '../src/contracts.ts'
import { type WebAuthPluginOptions, webAuthPlugin } from '../src/plugin.ts'

/** What `web.origins` hands the pairing QR: only addresses another machine opens, never loopback, the safest first. */

const interfaces = Effect.succeed([
  { address: '127.0.0.1', family: 'IPv4' as const, internal: true },
  { address: '192.168.1.44', family: 'IPv4' as const, internal: false },
  { address: '100.101.102.103', family: 'IPv4' as const, internal: false },
  { address: 'fe80::1', family: 'IPv6' as const, internal: false },
])

const originsOf = (options: WebAuthPluginOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'web-app.db')
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([webAuthPlugin(options)])
      return yield* kernel.invoke(webOrigins, {})
    }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** A `config.set` that refuses with its own message and hint, as another plugin's guard does. */
const refusingConfigSet = (refusal: WebFailure) => {
  const configSet = defineOperation({
    id: 'config.set',
    kind: 'mutation',
    input: Schema.Struct({ key: Schema.String, value: Schema.Json, scope: Schema.optionalKey(Schema.String) }),
    output: Schema.Struct({}),
    error: WebFailure,
  })
  return definePlugin({
    id: 'fixture-config-refuse',
    version: '1.0.0',
    operations: [configSet],
    setup: Effect.succeed([contribute(configSet).impl({ name: 'fixture', run: () => Effect.fail(refusal) })]),
  })
}

describe('web.origins', () => {
  it.effect('a loopback bind lists nothing a phone could open, and offers to listen on the local network', () =>
    Effect.gen(function* () {
      const answer = yield* originsOf({ address: Effect.succeed(Option.some('127.0.0.1:7340')), networkAddresses: interfaces })
      assert.deepStrictEqual(answer, { origins: [], enable: [{ reach: 'lan', operation: 'web.listenOnLan' }] })
    }),
  )

  it.effect('LAN listening the owner turned on lists the Wi-Fi address with no allowInsecureOrigins, and offers nothing more', () =>
    Effect.gen(function* () {
      const answer = yield* originsOf({
        address: Effect.succeed(Option.some('0.0.0.0:7340')),
        server: Effect.succeed({ host: '0.0.0.0', port: 7340, lan: { enabled: true, host: '0.0.0.0' } }),
        networkAddresses: interfaces,
      })
      assert.deepStrictEqual(answer, {
        origins: [
          { reach: 'tailnet', origin: 'http://100.101.102.103:7340' },
          { reach: 'lan', origin: 'http://192.168.1.44:7340' },
        ],
        enable: [],
      })
    }),
  )

  it.effect('a wildcard bind lists the tailnet address, and a Wi-Fi address only once its plain http is allowed', () =>
    Effect.gen(function* () {
      const bound = { address: Effect.succeed(Option.some('0.0.0.0:7340')), networkAddresses: interfaces }
      assert.deepStrictEqual((yield* originsOf(bound)).origins, [{ reach: 'tailnet', origin: 'http://100.101.102.103:7340' }])
      const allowed = yield* originsOf({ ...bound, allowInsecureOrigins: ['192.168.1.44:7340'] })
      assert.deepStrictEqual(allowed.origins, [
        { reach: 'tailnet', origin: 'http://100.101.102.103:7340' },
        { reach: 'lan', origin: 'http://192.168.1.44:7340' },
      ])
    }),
  )

  it.effect('a public URL comes first, before what the bind answers on', () =>
    Effect.gen(function* () {
      const answer = yield* originsOf({
        publicUrl: 'https://studio.example.com/',
        address: Effect.succeed(Option.some('100.101.102.103:7340')),
        networkAddresses: interfaces,
      })
      assert.deepStrictEqual(answer.origins, [
        { reach: 'internet', origin: 'https://studio.example.com' },
        { reach: 'tailnet', origin: 'http://100.101.102.103:7340' },
      ])
    }),
  )

  it.effect('web.listenOnLan carries the config.set refusal message and hint', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'web-app.db')
      const refusal = new WebFailure({
        message: 'federation needs federation.publicUrl',
        hint: 'Set federation.publicUrl, or turn federation off.',
      })
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([webAuthPlugin({}), refusingConfigSet(refusal)])
        const failed = yield* Effect.flip(kernel.invoke(webListenOnLan, {}))
        assert.strictEqual(failed._tag, 'WebFailure')
        assert.strictEqual(failed.message, refusal.message)
        assert.strictEqual(failed.hint, refusal.hint)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
