import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { local } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path } from 'effect'
import { pluginsInstall } from '../src/contracts.ts'
import { allowUnenforcedNetwork, managerBuiltins, scratch } from './harness.ts'

/** An installed plugin whose entry imports `specifier`, which the host does not provide. */
const writeLost = (directory: string, specifier: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(directory, 'notrecode.plugin.json'),
      JSON.stringify({ id: 'lost', version: '1.0.0', entry: 'src/lost.ts', capabilities: { operations: [], permissions: [] } }),
    )
    yield* fs.writeFileString(
      path.join(directory, 'src', 'lost.ts'),
      `import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import * as missing from '${specifier}'

export default definePlugin({ id: 'lost', version: '1.0.0', setup: Effect.sync(() => (missing === undefined ? [] : [])) })
`,
    )
  })

const session = <A, E>(home: string, use: Effect.Effect<A, E, Kernel | FileSystem.FileSystem | Path.Path>) =>
  use.pipe(
    Effect.provide(
      local({ project: null, pluginLoad: 'once', builtins: () => managerBuiltins }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))),
      ),
    ),
  )

// Boots a runtime (SQLite, built-ins, the plugin host) and starts an isolated Node child: seconds, not milliseconds.
const boots = 30_000

describe('an installed plugin that imports what the host does not provide', () => {
  for (const [what, specifier, code] of [
    ['a part of a lent package that is not lent', '@notrecode/web-plugin/not-lent', 'ERR_PACKAGE_PATH_NOT_EXPORTED'],
    ['a package nobody lends', 'left-pad-nowhere', 'ERR_MODULE_NOT_FOUND'],
  ] as const) {
    it.live(
      `is refused with the module it imports named: ${what}`,
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* allowUnenforcedNetwork(dirs.home)
          const path = yield* Path.Path
          const source = path.join(dirs.sources, 'lost')
          yield* writeLost(source, specifier)
          yield* session(
            dirs.home,
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const refused = yield* Effect.flip(kernel.invoke(pluginsInstall, { source }))
              const said = `${refused.message} ${'hint' in refused ? String(refused.hint) : ''}`
              assert.include(said, `imports ${specifier}, which the host does not provide`, `names the module: ${said}`)
              assert.include(said, code, `says why it is missing: ${said}`)
            }),
          )
        }).pipe(Effect.provide(NodeServices.layer)),
      boots,
    )
  }
})
