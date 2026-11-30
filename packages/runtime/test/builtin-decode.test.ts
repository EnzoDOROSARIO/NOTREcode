import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, Layer, Schema } from 'effect'
import { builtin, local, type ProfileOptions } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * A built-in whose config Schema records every decode of it. The count is what tells a boot that decodes only the entries
 * it loads apart from one that decodes the whole catalog, without timing anything.
 */
const counted = <A>(options: { readonly id: string; readonly config: Schema.Codec<A, unknown>; readonly decodes: Array<string> }) =>
  builtin({
    id: options.id,
    description: `fixture: ${options.id}`,
    enabledByDefault: false,
    config: options.config.pipe(
      Schema.check(
        Schema.makeFilter(() => {
          options.decodes.push(options.id)
        }),
      ),
    ),
    plugins: () => [],
  })

const NoConfig = Schema.Struct({})
const Label = Schema.Struct({ label: Schema.String })

const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ MAOCODE_HOME: options.home })))))

/**
 * A built-in's config is decoded by its own `resolve`, which `resolveBuiltins` calls for the entries it keeps: an entry
 * the profile or its own switch leaves off costs no decode. The switch is checked before the Schema, so a home that turns
 * most of the catalog off pays for what it loads.
 */
describe('built-in config decode', () => {
  it.live('a profile that disables 40 built-ins decodes only the one it enables', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const decodes: Array<string> = []
      const off = Array.from({ length: 40 }, (_, index) => `fixture-off-${index}`)
      const entries = [...off.map(id => counted({ id, config: NoConfig, decodes })), counted({ id: 'fixture-on', config: NoConfig, decodes })]
      yield* dirs.writeJson(dirs.installationFile, {
        plugins: { builtin: Object.fromEntries([...off.map(id => [id, { enabled: false }]), ['fixture-on', { enabled: true }]]) },
      })
      yield* session({
        home: dirs.home,
        profile: { project: dirs.project, pluginLoad: 'off', builtins: entries },
        use: Effect.map(Kernel, () => undefined),
      })
      assert.deepStrictEqual(decodes, ['fixture-on'])
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('an invalid config fails the boot only while its entry is enabled', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const decodes: Array<string> = []
      const entry = counted({ id: 'fixture-label', config: Label, decodes })
      const profile = { project: dirs.project, pluginLoad: 'off', builtins: [entry] } as const
      yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { 'fixture-label': { enabled: false, config: { label: 42 } } } } })
      yield* session({ home: dirs.home, profile, use: Effect.map(Kernel, () => undefined) })
      assert.deepStrictEqual(decodes, [], 'a disabled entry decodes nothing')
      // On, the same value is decoded at boot and reported with the key to fix.
      yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { 'fixture-label': { enabled: true, config: { label: 42 } } } } })
      const failure = yield* Effect.flip(session({ home: dirs.home, profile, use: Effect.map(Kernel, () => undefined) }))
      assert.include(String(failure), 'plugins.builtin.fixture-label.config is invalid')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
