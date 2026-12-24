import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import {
  HealthEntries,
  Said,
  checkoutFile,
  contributionsSay,
  delegationContracts,
  diagramsMetadata,
  eventually,
  fleetCoordinator,
  greetPlugin,
  landerMain,
  launcherDescription,
  launcherMetadata,
  launcherPlugin,
  liveThroughAnEdit,
  servedHome,
  hotLayerTimeout,
  webBuildLayer,
  workflowsPlugin,
} from './served-hot-reload-harness.ts'

/** A plugin file or a built-in edited under a running `notre serve` is live in the same process (docs/guide/hot-reload.md; the shared harness and its checkout lock: `served-hot-reload-harness.ts`). */
describe('notre serve --hot: a plugin edit is live in the running server', () => {
  it.layer(webBuildLayer, { excludeTestServices: true, timeout: hotLayerTimeout })(it => {
    it.effect(
      'a plugin file: the edited plugin answers anew within seconds, same pid, the page keeps its socket, the streaming turn finishes',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const served = yield* servedHome({ args: [], plugins: { 'greet.plugin.ts': greetPlugin('hello') } })
          const said = Effect.map(served.call('greet.say', {}), body => Schema.decodeUnknownSync(Said)(body).text)
          assert.strictEqual(yield* said, 'hello', 'the plugin file as booted')
          const fs = yield* FileSystem.FileSystem
          yield* liveThroughAnEdit({
            served,
            edit: fs.writeFileString(path.join(served.home, 'plugins', 'greet.plugin.ts'), greetPlugin('hello, edited')),
            answered: Effect.map(said, text => text === 'hello, edited'),
          })
        }).pipe(Effect.scoped),
      // One server from source, one browser and one scripted turn.
      300_000,
    )

    it.effect(
      'a built-in under --hot: its edited source is served within seconds, same pid, the page keeps its socket, the streaming turn finishes',
      () =>
        Effect.gen(function* () {
          const metadata = yield* checkoutFile(launcherMetadata)
          const served = yield* servedHome({ args: ['--hot'] })
          assert.isTrue(yield* contributionsSay(served.call, launcherDescription), 'the launcher as booted')
          const edited = 'Choose a view, edited live.'
          yield* liveThroughAnEdit({
            served,
            edit: metadata.write(metadata.original.replace(launcherDescription, edited)),
            answered: contributionsSay(served.call, edited),
          })
        }).pipe(Effect.scoped),
      300_000,
    )

    // Breaker finding B7 (verification/bench/hmr/README.md): an editor's atomic save (write a temporary file, rename it over the
    // source) blinded Node's recursive watch on Linux after the first rename, so the second save was never served.
    it.effect(
      'a built-in on the default hot server saved by an atomic rename-save twice serves both edits',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const metadata = yield* checkoutFile(launcherMetadata)
          const served = yield* servedHome({ args: [] })
          assert.isTrue(yield* contributionsSay(served.call, launcherDescription), 'the launcher as booted')
          const save = (edited: string) =>
            Effect.gen(function* () {
              const temporary = `${launcherMetadata}.hot-save.tmp`
              yield* fs.writeFileString(temporary, metadata.original.replace(launcherDescription, edited))
              yield* fs.rename(temporary, launcherMetadata)
            })
          const first = 'Choose a view, renamed once.'
          yield* save(first)
          yield* eventually(
            contributionsSay(served.call, first).pipe(Effect.orElseSucceed(() => false)),
            '60 seconds',
            served.failure('the first rename-save to be served'),
          )
          const second = 'Choose a view, renamed twice.'
          yield* save(second)
          yield* eventually(
            contributionsSay(served.call, second).pipe(Effect.orElseSucceed(() => false)),
            '60 seconds',
            served.failure('the second rename-save to be served'),
          )
        }).pipe(Effect.scoped),
      300_000,
    )

    it.effect(
      '--no-hot opts out: the server records hot false',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const served = yield* servedHome({ args: ['--no-hot'] })
          const record = yield* fs.readFileString(path.join(served.home, 'servers', 'served.json'))
          assert.include(record, '"hot":false', 'the served record keeps the opt-out')
        }).pipe(Effect.scoped),
      300_000,
    )

    it.effect(
      'a built-in edit whose setup throws, or whose imported file throws as it evaluates, keeps the version serving and says so in health.list; the next good save loads',
      () =>
        Effect.gen(function* () {
          const plugin = yield* checkoutFile(launcherPlugin)
          const metadata = yield* checkoutFile(launcherMetadata)
          const served = yield* servedHome({ args: ['--hot'] })
          const reported = Effect.map(
            served.call('health.list', { source: 'hot:@notrecode/launcher' }),
            body => Schema.decodeUnknownSync(HealthEntries)(body).entries,
          )
          assert.isTrue(yield* contributionsSay(served.call, launcherDescription), 'the launcher as booted')

          // Its setup dies in this server only: another test's server booting meanwhile has no nonce.
          const throwing = plugin.original.replace(
            'setup: Effect.succeed([',
            `setup: globalThis.process.env['NOTRECODE_TEST_HOT_NONCE'] === ${JSON.stringify(served.nonce)} ? Effect.die(new Error('hot probe failure')) : Effect.succeed([`,
          )
          assert.notStrictEqual(throwing, plugin.original, 'the edit reached the setup')
          yield* plugin.write(throwing)
          yield* eventually(
            Effect.map(reported, entries => entries.length > 0),
            '20 seconds',
            served.failure('health.list to report the edit that was kept out'),
          )
          const [entry] = yield* reported
          assert.include(entry?.problem ?? '', 'keeps serving', 'the entry says the previous version serves')
          assert.include(entry?.hint ?? '', 'plugins/launcher/src/plugin.ts', 'the hint names the file to fix')
          assert.isTrue(yield* contributionsSay(served.call, launcherDescription), 'the previous launcher still answers')
          assert.isTrue(globalThis.process.kill(served.serve.pid, 0), 'the server never went down')

          // Fixed: the next save that loads is served, and the entry is answered.
          yield* plugin.write(plugin.original)
          const edited = 'Choose a view, fixed and edited.'
          yield* metadata.write(metadata.original.replace(launcherDescription, edited))
          yield* eventually(
            contributionsSay(served.call, edited).pipe(Effect.orElseSucceed(() => false)),
            '20 seconds',
            served.failure('the fixed edit to be served'),
          )
          yield* eventually(
            Effect.map(reported, entries => entries.length === 0),
            '20 seconds',
            served.failure('the health entry to be answered'),
          )

          // Breaker finding B8 (verification/bench/hmr/README.md): a file the plugin imports lazily evaluates only in the apply, where
          // its throw was a defect. It ended the watch of every built-in, silently, and no later save was ever served.
          yield* metadata.write(
            `${metadata.original}\nif (globalThis.process.env['NOTRECODE_TEST_HOT_NONCE'] === ${JSON.stringify(served.nonce)}) throw new Error('hot probe evaluation')\n`,
          )
          yield* eventually(
            Effect.map(reported, entries => entries.length > 0),
            '20 seconds',
            served.failure('health.list to report the import that failed to evaluate'),
          )
          assert.include((yield* reported)[0]?.problem ?? '', 'hot probe evaluation', 'the entry names the error')
          const afterBroken = 'Choose a view, after a broken import.'
          yield* metadata.write(metadata.original.replace(launcherDescription, afterBroken))
          yield* eventually(
            contributionsSay(served.call, afterBroken).pipe(Effect.orElseSucceed(() => false)),
            '20 seconds',
            served.failure('the save after the broken import to be served'),
          )
          yield* eventually(
            Effect.map(reported, entries => entries.length === 0),
            '20 seconds',
            served.failure('the evaluation entry to be answered'),
          )
        }).pipe(Effect.scoped),
      300_000,
    )

    // Breaker finding B1 (verification/bench/hmr/README.md): one save of a good and a broken built-in kept both out, under one
    // health entry naming both, which no later save ever answered.
    it.effect(
      'a save mixing a good and a broken built-in serves the good one at once; only the broken one is reported, and its fix answers it',
      () =>
        Effect.gen(function* () {
          const metadata = yield* checkoutFile(launcherMetadata)
          const workflows = yield* checkoutFile(workflowsPlugin)
          const served = yield* servedHome({ args: ['--hot'] })
          const reported = Effect.map(served.call('health.list', {}), body =>
            Schema.decodeUnknownSync(HealthEntries)(body).entries.filter(entry => entry.source.startsWith('hot:')),
          )
          const throwing = workflows.original.replace(
            'setup: Effect.succeed([',
            `setup: globalThis.process.env['NOTRECODE_TEST_HOT_NONCE'] === ${JSON.stringify(served.nonce)} ? Effect.die(new Error('hot probe failure')) : Effect.succeed([`,
          )
          assert.notStrictEqual(throwing, workflows.original, 'the edit reached the workflows setup')
          const edited = 'Choose a view, saved with a broken neighbour.'
          // One save of both: written back to back, inside the watcher's batch window.
          yield* Effect.all([metadata.write(metadata.original.replace(launcherDescription, edited)), workflows.write(throwing)], { concurrency: 'unbounded' })
          yield* eventually(
            contributionsSay(served.call, edited).pipe(Effect.orElseSucceed(() => false)),
            '30 seconds',
            served.failure('the good half to be served'),
          )
          yield* eventually(
            Effect.map(reported, entries => entries.length > 0),
            '30 seconds',
            served.failure('the broken half to be reported'),
          )
          assert.deepStrictEqual(
            (yield* reported).map(entry => entry.source),
            ['hot:@notrecode/workflows'],
            'one entry, for the broken package only',
          )
          yield* workflows.write(workflows.original)
          yield* eventually(
            Effect.map(reported, entries => entries.length === 0),
            '30 seconds',
            served.failure('the fixed package to answer its entry'),
          )
        }).pipe(Effect.scoped),
      300_000,
    )

    // Breaker round 5 follow-up: a save that changed no byte (an editor's plain save, a formatter with nothing to do) built a
    // new generation. Planted fault: drop the hash comparison in `effectOf` and the "already runs this code" line never comes.
    it.effect(
      'a save with the bytes that run reloads nothing, and putting a kept-out edit back answers its entry',
      () =>
        Effect.gen(function* () {
          const plugin = yield* checkoutFile(launcherPlugin)
          const metadata = yield* checkoutFile(launcherMetadata)
          const served = yield* servedHome({ args: ['--hot'] })
          const reloads = Effect.map(served.serve.stderr, text => text.split('hot: reloaded @notrecode/launcher@hot.').length - 1)
          const unchanged = Effect.map(served.serve.stderr, text => text.split('@notrecode/launcher already runs this code').length - 1)
          const reported = Effect.map(
            served.call('health.list', { source: 'hot:@notrecode/launcher' }),
            body => Schema.decodeUnknownSync(HealthEntries)(body).entries,
          )
          const edited = metadata.original.replace(launcherDescription, 'Choose a view, saved twice.')
          yield* metadata.write(edited)
          yield* eventually(
            Effect.map(reloads, count => count === 1),
            '60 seconds',
            served.failure('the edit to be served'),
          )
          const recognised = yield* unchanged
          yield* metadata.write(edited)
          yield* eventually(
            Effect.map(unchanged, count => count > recognised),
            '30 seconds',
            served.failure('the same bytes to be recognised'),
          )
          assert.strictEqual(yield* reloads, 1, 'the second save reloaded nothing')

          // Kept out, then put back: the code that runs is on disk again, so the entry is answered without a reload.
          yield* plugin.write(
            plugin.original.replace(
              'setup: Effect.succeed([',
              `setup: globalThis.process.env['NOTRECODE_TEST_HOT_NONCE'] === ${JSON.stringify(served.nonce)} ? Effect.die(new Error('hot probe failure')) : Effect.succeed([`,
            ),
          )
          yield* eventually(
            Effect.map(reported, entries => entries.length > 0),
            '30 seconds',
            served.failure('the kept-out edit to be reported'),
          )
          yield* plugin.write(plugin.original)
          yield* eventually(
            Effect.map(reported, entries => entries.length === 0),
            '30 seconds',
            served.failure('putting the edit back to answer its entry'),
          )
          assert.strictEqual(yield* reloads, 1, 'putting it back reloaded nothing')
          assert.isTrue(yield* contributionsSay(served.call, 'Choose a view, saved twice.'), 'the served edit still answers')
        }).pipe(Effect.scoped),
      300_000,
    )

    // Breaker round 5 follow-up: deleting a file the plugin imports was reported as "does not import it", since the graph
    // is read after the file is gone. Planted fault: leave `closure.missing` out of `effectOf` and no entry is reported.
    it.effect(
      'deleting a file a built-in imports keeps the version serving and says so in health.list; putting it back answers it',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const metadata = yield* checkoutFile(launcherMetadata)
          const served = yield* servedHome({ args: ['--hot'] })
          const reported = Effect.map(
            served.call('health.list', { source: 'hot:@notrecode/launcher' }),
            body => Schema.decodeUnknownSync(HealthEntries)(body).entries,
          )
          assert.isTrue(yield* contributionsSay(served.call, launcherDescription), 'the launcher as booted')
          yield* fs.remove(launcherMetadata)
          yield* eventually(
            Effect.map(reported, entries => entries.length > 0),
            '30 seconds',
            served.failure('the deleted import to be reported'),
          )
          assert.isTrue(yield* contributionsSay(served.call, launcherDescription), 'the version that served still answers')
          yield* metadata.write(metadata.original)
          yield* eventually(
            Effect.map(reported, entries => entries.length === 0),
            '30 seconds',
            served.failure('the restored file to answer the entry'),
          )
        }).pipe(Effect.scoped),
      300_000,
    )

    // Finding B4 (verification/bench/hmr/README.md): a package that carries its own built-in entry (`./builtin`, loaded outside
    // `loadPlugin`) was neither watched nor reloaded by --hot.
    it.effect(
      'a built-in that carries its own entry (diagrams) reloads under --hot like the others',
      () =>
        Effect.gen(function* () {
          const metadata = yield* checkoutFile(diagramsMetadata)
          const served = yield* servedHome({ args: ['--hot'] })
          assert.isTrue(yield* contributionsSay(served.call, 'Mermaid diagram'), 'the diagrams block as booted')
          const edited = 'Mermaid diagram, edited live'
          yield* metadata.write(metadata.original.replace("title: 'Mermaid diagram'", `title: '${edited}'`))
          yield* eventually(
            contributionsSay(served.call, edited).pipe(Effect.orElseSucceed(() => false)),
            '30 seconds',
            served.failure('the edited diagrams entry to be served'),
          )
        }).pipe(Effect.scoped),
      300_000,
    )

    it.effect(
      'a built-in save says what it replaced: its own code behind its own name, a copy another package keeps, or nothing',
      () =>
        Effect.gen(function* () {
          const coordinator = yield* checkoutFile(fleetCoordinator)
          const contracts = yield* checkoutFile(delegationContracts)
          const lander = yield* checkoutFile(landerMain)
          const served = yield* servedHome({ args: ['--hot'] })
          const says = (line: RegExp, what: string) =>
            eventually(
              Effect.map(served.serve.stderr, text => line.test(text)),
              '30 seconds',
              served.failure(what),
            )
          yield* says(/hot: watching the sources/u, 'the watchers')

          yield* coordinator.write(`${coordinator.original}\n// saved by a test\n`)
          yield* says(/hot: reloaded @notrecode\/fleet@hot\./u, 'the reload of a file fleet reaches by its own name')

          yield* lander.write(`${lander.original}\n// saved by a test\n`)
          yield* says(/lander-main\.ts saved; the running plugin does not import it, so nothing was reloaded/u, 'the save that replaced nothing')
          assert.notInclude(yield* served.serve.stderr, 'hot: reloaded @notrecode/integration-queue')

          yield* contracts.write(`${contracts.original}\n// saved by a test\n`)
          // The line names three packages and counts the others, so a new importer may push any one name out of it.
          yield* says(/delegation\/src\/contracts\.ts: @notrecode\/.+ still run the earlier copy; notre serve --restart/u, 'the copy others keep')
          yield* eventually(
            Effect.map(served.call('runtime.info', {}), body => body.includes('"restart-needed"')),
            '30 seconds',
            served.failure('the last hot change to say the contract needs a restart'),
          )
        }).pipe(Effect.scoped),
      300_000,
    )
  })
})
