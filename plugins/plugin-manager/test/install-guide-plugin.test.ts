import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { uiContributions, uiModule } from '@notrecode/runtime-contracts/ui'
import { Effect, Path } from 'effect'
import { pluginsInstall } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

// Each test boots a runtime (SQLite, built-ins, the plugin host) and imports the module from disk: seconds.
const boots = 30_000

/**
 * The plugin-author guide's worked example must be copyable into an installation, not just loaded by the docs: it is
 * the plugin the default registry seeds (registries.md S7), so `plugins.install` reads its own manifest, copies the
 * folder and serves both UI modules from inside the content directory.
 */
describe('the guide example as an installed plugin', () => {
  it.live(
    'installs docs/guide/hello-panel from its own folder and serves both of its UI modules',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.resolve(import.meta.dirname, '..', '..', '..', 'docs', 'guide', 'hello-panel')
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* kernel.invoke(pluginsInstall, { source })
            assert.strictEqual(installed.id, 'scratchpad')
            assert.strictEqual(installed.version, '1.0.0')
            assert.match(installed.lock.integrity, /^sha256-[0-9a-f]{64}$/)
            assert.include(installed.generation.added, 'scratchpad')
            const entries = yield* kernel.invoke(uiContributions, {})
            assert.deepStrictEqual(
              entries.filter(entry => entry.plugin === 'scratchpad').map(entry => [entry.id, 'source' in entry ? entry.source : null]),
              [
                ['scratchpad.note', { _tag: 'Module', path: 'ui/note.js' }],
                ['scratchpad.status', { _tag: 'Module', path: 'ui/status.js' }],
              ],
            )
            const served = yield* kernel.invoke(uiModule, { plugin: 'scratchpad', path: 'ui/status.js' })
            assert.include(served.source, 'scratchpad')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})
