import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { startersList } from '@maocode/starters/contracts'
import { Effect, Layer } from 'effect'
import { local, type ProfileOptions, type Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ MAOCODE_HOME: options.home })))))

/**
 * The starters built-in: three tasks for an empty thread, derived from the project the installation runs for. The plugin
 * package owns the derivation; the wiring lives in the runtime, which also exposes the read to MCP when that built-in is
 * active.
 */
describe('the starters built-in', () => {
  it.live(
    'is on by default, answers three tasks for the project, and exposes the read on every channel',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const answer = yield* kernel.invoke(startersList, {})
            // The profile's project is the directory the read derives from; three rows whatever it holds.
            assert.strictEqual(answer.project, dirs.project)
            assert.strictEqual(answer.tasks.length, 3)
            assert.strictEqual(new Set(answer.tasks.map(task => task.id)).size, 3)

            const exposed = yield* kernel.invoke(toolsExposed, {})
            const entry = exposed.find(candidate => candidate._tag !== 'Resource' && candidate.operation === 'starters.list')
            assert.deepInclude(entry, { _tag: 'Tool', title: 'Starter tasks', readOnly: true, cli: { path: ['starters'] } })
            assert.include(JSON.stringify(entry), '\u0022each\u0022:\u0022tasks\u0022', 'the CLI and palette show one block per task')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // It boots the runtime (its plugins, storage and migrations) rather than calling the plugin alone.
    15_000,
  )

  it.live(
    'answers no task on an installation without a project, so the empty page draws nothing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: null, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.deepStrictEqual(yield* kernel.invoke(startersList, {}), { project: null, tasks: [], unreadable: 0 })
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    15_000,
  )
})
