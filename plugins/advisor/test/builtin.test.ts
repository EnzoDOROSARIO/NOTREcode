import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type Exposure, toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { advisorAsk } from '../src/contracts.ts'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { exposureOf, local, type ProfileOptions, type Runtime, runtimeInfo } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'

/** A fresh installation home and project directory; `NOTRECODE_HOME` is the only environment the runtime sees. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-advisor-builtin-' })
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(project, { recursive: true })

  return {
    home,
    project,
    installationFile: path.join(home, 'config.json'),
    writeJson: (file: string, value: Schema.Json) =>
      Effect.andThen(fs.makeDirectory(path.dirname(file), { recursive: true }), fs.writeFileString(file, JSON.stringify(value))),
  }
})

const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(
    Effect.provide(
      local(options.profile).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))),
      ),
    ),
  )

const advisorEntries = (exposed: ReadonlyArray<Exposure>) =>
  exposed.flatMap(entry => (entry._tag === 'Tool' && entry.operation === 'advisor.ask' ? [entry] : []))

describe('the advisor built-in', () => {
  it('is in no exposure group: a default client token, a UI token or an admin token cannot reach it', () => {
    for (const group of [['@default'], ['@ui'], ['@admin'], ['@default', '@ui', '@admin']])
      assert.notInclude(exposureOf({ expose: group, operations: [advisorAsk] }), 'advisor.ask', group.join('+'))
  })

  it.live(
    'is off in a default profile and offers advisor.ask once the installation enables it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.notInclude((yield* kernel.invoke(runtimeInfo, {})).plugins.builtin, 'advisor')
            assert.lengthOf(advisorEntries(yield* kernel.invoke(toolsExposed, {})), 0, 'off by default: no tool spends tokens on a second model')
          }),
        })

        yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { advisor: { enabled: true, config: { model: 'scripted/default' } } } } })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.include((yield* kernel.invoke(runtimeInfo, {})).plugins.builtin, 'advisor')
            const [entry] = advisorEntries(yield* kernel.invoke(toolsExposed, {}))
            assert.isDefined(entry, 'enabling the built-in exposes advisor.ask')
            assert.deepInclude(entry?.cli, { path: ['advisor', 'ask'] })
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    // It boots the whole runtime (its plugins, storage and migrations) rather than calling the plugin alone.
    15_000,
  )
})
