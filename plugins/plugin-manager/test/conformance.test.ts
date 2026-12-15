import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { builtin } from '@notrecode/runtime'
import { Effect, Path, Schema } from 'effect'
import { type ConformanceResult, pluginsConformance, pluginsInstall } from '../src/contracts.ts'
import { managerBuiltins, scratch, session, writeGreeter } from './harness.ts'

// Each test boots a runtime, and a built-in run boots a second, scratch one: seconds, not milliseconds.
const boots = 30_000

class WipeFailed extends Schema.TaggedError<WipeFailed>()('WipeFailed', { message: Schema.String }) {}

const wiperPurge = defineOperation({
  id: 'wiper.purge',
  kind: 'mutation',
  description: 'Deletes every wiper row. Runs only when the user asked.',
  input: Schema.Struct({}),
  output: Schema.Struct({ purged: Schema.Int }),
  error: WipeFailed,
})

/** One breach per rule it can show: destructive without `confirm: true`, an error without a hint. */
const wiper = builtin({
  id: 'wiper',
  description: 'A built-in that breaks two conformance rules.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  plugins: () => [
    definePlugin({
      id: 'wiper',
      version: '1.0.0',
      operations: [wiperPurge],
      setup: Effect.succeed([
        contribute(wiperPurge).impl({ name: 'wiper', run: () => Effect.succeed({ purged: 0 }) }),
        exposeTools({ name: 'wiper', entries: [{ _tag: 'Tool', operation: wiperPurge.id, destructive: true }] }),
      ]),
    }),
  ],
})

const failing = (result: ConformanceResult) =>
  result.reports.flatMap(report => report.checks.filter(check => check.status === 'fail').map(check => `${report.plugin}:${check.check}`))
const statusOf = (result: ConformanceResult, check: string) => result.reports[0]?.checks.find(each => each.check === check)?.status

describe('plugins.conformance', () => {
  it.live(
    'a built-in with its requirements conforms; a breaching one reports exactly its failed checks; an unknown id is PluginNotFound',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { builtins: () => [...managerBuiltins, wiper] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const inbox = yield* kernel.invoke(pluginsConformance, { plugin: 'inbox' })
            assert.deepStrictEqual(failing(inbox), [], 'inbox loads alone beside threads and runs, which it requires')
            assert.deepInclude(inbox, { plugin: 'inbox', kind: 'builtin', passed: true })
            assert.strictEqual(statusOf(inbox, 'hot-reload'), 'pass')
            assert.include(inbox.method, 'temporary home')

            const breached = yield* kernel.invoke(pluginsConformance, { plugin: 'wiper' })
            assert.isFalse(breached.passed)
            assert.deepStrictEqual(failing(breached), ['wiper:destructive-confirm', 'wiper:errors-hint'])

            const unknown = yield* Effect.flip(kernel.invoke(pluginsConformance, { plugin: 'nope' }))
            assert.strictEqual(unknown._tag, 'PluginNotFound')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'an installed plugin is checked from what it serves and loaded again isolated with what its manifest requests',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            // Granted `net` so the isolated child starts where no network sandbox can run (the GitHub runner forbids
            // unprivileged user namespaces): this test claims the isolated tier's checks, not the network denial.
            yield* kernel.invoke(pluginsInstall, { source, grant: ['net'] })
            const result = yield* kernel.invoke(pluginsConformance, { plugin: 'greeter' })
            assert.deepInclude(result, { plugin: 'greeter', kind: 'installed', passed: false })
            assert.deepStrictEqual(result.reports[0]?.operations, ['greet.say'])
            assert.strictEqual(statusOf(result, 'isolated-setup'), 'skip', 'its code is never loaded twice in this process')
            assert.strictEqual(statusOf(result, 'hot-reload'), 'skip')
            assert.notStrictEqual(statusOf(result, 'isolated-grants'), 'skip', 'the isolated load ran')
            assert.strictEqual(statusOf(result, 'exposure-classified'), 'fail', 'greet.say is neither a tool nor internal')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
