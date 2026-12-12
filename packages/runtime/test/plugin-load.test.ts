import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { PluginApiShimFailed } from '@notrecode/plugin-host'
import { registerPluginApiModules } from '@notrecode/runtime/plugin-api-registry'
import { Cause, Effect, Exit, Option } from 'effect'
import { preparePluginApiSource } from '../src/plugin-api.ts'
import { loadPluginEffect, packageMissingHint, PluginPackageMissing } from '../src/plugin-load.ts'

/*
 * A package the core imports on demand, missing from the installation, fails the call instead of dying: a caller can
 * name the package and its one recovery path, and a boot can disable the feature. `preparePluginApiSource` mixes a
 * locally registered loader into the same class of failure, so a rejection there reads as a shim failure.
 */

/** The typed failure an exit carries, so a test can assert on it instead of on a rendered cause. */
const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined => (Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined)

const directory = '/nonexistent/notrecode/plugins/hello'

describe('preparePluginApiSource', () => {
  it.effect('fails with PluginApiShimFailed when the registered loader rejects', () =>
    Effect.gen(function* () {
      registerPluginApiModules(() => Promise.reject(new Error('the plugin API modules are not installed')))
      const exit = yield* preparePluginApiSource(directory).pipe(Effect.exit)
      const error = failureOf(exit)
      assert.instanceOf(error, PluginApiShimFailed, Exit.isFailure(exit) ? Cause.pretty(exit.cause) : '')
      assert.strictEqual(error instanceof PluginApiShimFailed ? error.directory : undefined, directory)
      assert.include(error instanceof PluginApiShimFailed ? error.reason : '', 'the plugin API modules are not installed')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('loadPluginEffect', () => {
  it.effect('fails with PluginPackageMissing, naming the package and its recovery path, when the loader rejects', () =>
    Effect.gen(function* () {
      // What `loadPlugin('@notrecode/compute-ssh')` does on an installation whose node_modules no longer has the package.
      const exit = yield* loadPluginEffect('@notrecode/compute-ssh', () => Promise.reject(new Error("Cannot find package '@notrecode/compute-ssh'"))).pipe(
        Effect.exit,
      )
      const error = failureOf(exit)
      assert.instanceOf(error, PluginPackageMissing, Exit.isFailure(exit) ? Cause.pretty(exit.cause) : '')
      assert.strictEqual(error instanceof PluginPackageMissing ? error.package : undefined, '@notrecode/compute-ssh')
      assert.include(error instanceof PluginPackageMissing ? error.message : '', '@notrecode/compute-ssh')
      assert.strictEqual(error instanceof PluginPackageMissing ? error.hint : undefined, packageMissingHint)
    }),
  )

  it.effect('answers the module the loader resolved', () =>
    Effect.gen(function* () {
      const module = yield* loadPluginEffect('@notrecode/compute-ssh', () => Promise.resolve({ sshComputePlugin: 'plugin' }))
      assert.deepStrictEqual(module, { sshComputePlugin: 'plugin' })
    }),
  )
})
