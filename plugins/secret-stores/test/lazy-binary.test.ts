import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host, type HostShape } from '@notrecode/host'
import { makeKernel } from '@notrecode/kernel/kernel'
import { secretBackends } from '@notrecode/runtime-contracts/secret-backends'
import { ConfigProvider, Context, Effect, FileSystem, Layer, Ref } from 'effect'
import { secretStoresPlugin } from '../src/plugin.ts'

/**
 * Booting notrecode on Linux must not look for `secret-tool`: a command that never reads a secret (`status`, `threads list`,
 * a `repl` before a keyed call) pays nothing for a store it will not touch. The walk over `PATH` happens on the first
 * probe or command, and once per generation: `PATH` may have changed by the time a hot reload builds the next one.
 *
 * The count is what proves it, not a clock: `exists` is the only call a walk makes, one per `PATH` entry, so three
 * entries mean three calls for one lookup and six for the two lookups setup used to do.
 */
const session = (options: { readonly bus: boolean }) =>
  Effect.gen(function* () {
    // The platform services built once, so the file system the plugin reads is the one that counts the walk.
    const services = yield* Layer.build(NodeServices.layer)
    const fs = Context.get(services, FileSystem.FileSystem)
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-secret-tool-lazy-' })
    const lookups = yield* Ref.make(0)
    const counting: FileSystem.FileSystem = {
      ...fs,
      exists: file => Effect.andThen(file.endsWith('/secret-tool') ? Ref.update(lookups, count => count + 1) : Effect.void, fs.exists(file)),
    }
    const host: HostShape = {
      ...(yield* Host),
      env: Effect.succeed(options.bus ? { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' } : {}),
    }
    const kernel = yield* makeKernel([secretStoresPlugin({ home, platform: 'linux' })]).pipe(
      Effect.provideContext(Context.add(Context.add(services, FileSystem.FileSystem, counting), Host, host)),
    )

    return { kernel, lookups }
  })

const lookups = (lookups: Ref.Ref<number>) => Ref.get(lookups)

/** A three-directory PATH nothing holds: one lookup is three `exists` calls, and the binary stays the bare name. */
const path = Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { PATH: '/a:/b:/c' } })))

describe('the Secret Service binary', () => {
  it.live(
    'setup and a probe without a session bus walk PATH zero times',
    () =>
      Effect.gen(function* () {
        const { kernel, lookups: counter } = yield* session({ bus: false })
        assert.strictEqual(yield* lookups(counter), 0, 'building the kernel looks the binary up')
        // No session bus means `unsupported` whatever the binary says, so the report needs no lookup either.
        yield* kernel.invoke(secretBackends, {})
        assert.strictEqual(yield* lookups(counter), 0, 'a probe that cannot reach the service looks the binary up')
      }).pipe(Effect.scoped, path, Effect.orDie),
    20_000,
  )

  it.live(
    'the first probe walks PATH once, and every later one reuses it',
    () =>
      Effect.gen(function* () {
        const { kernel, lookups: counter } = yield* session({ bus: true })
        assert.strictEqual(yield* lookups(counter), 0, 'building the kernel looks the binary up')
        const first = yield* kernel.invoke(secretBackends, {})
        assert.strictEqual(yield* lookups(counter), 3, 'one walk over the three PATH entries')
        assert.strictEqual(first.backends.find(row => row.id === 'secret-service')?.state, 'missing', 'a bare name nothing on PATH holds is not installed')
        yield* kernel.invoke(secretBackends, {})
        assert.strictEqual(yield* lookups(counter), 3, 'the second probe walks PATH again')
      }).pipe(Effect.scoped, path, Effect.orDie),
    20_000,
  )
})
