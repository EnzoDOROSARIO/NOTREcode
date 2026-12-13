import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Lockfile, pluginsInstall } from '../src/contracts.ts'
import { scratch, session, writeGreeter } from './harness.ts'

const readLock = (file: string) =>
  Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => Effect.map(fs.readFileString(file), text => Schema.decodeUnknownSync(Lockfile)(JSON.parse(text))))

/** The `files` lines that report a grant: `greeter: grant (none) → trusted`. */
const grantLines = (files: ReadonlyArray<{ readonly change: string }>) => files.map(each => each.change).filter(change => change.includes(': grant '))

// Boots a runtime (SQLite, built-ins, the plugin host): seconds, not milliseconds.
const boots = 30_000

describe('install grant', () => {
  it.live(
    'a reinstall keeps the grant it had and reports a grant that changed',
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
            // Every install here is disabled: nothing loads, so the untrusted tier never needs the network namespace a
            // CI runner lacks (see the comment above `installFixture` in manager.test.ts).
            const install = (grant?: ReadonlyArray<string>) =>
              kernel
                .invoke(pluginsInstall, grant === undefined ? { source, enable: false } : { source, enable: false, grant })
                .pipe(Effect.catch(error => Effect.die(new Error(`plugins.install failed: ${error.message}\nhint: ${error.hint}`))))

            const first = yield* install([])
            assert.deepStrictEqual(grantLines(first.files), [], 'a first install granted nothing has no grant to report')

            const trusted = yield* install(['trusted'])
            assert.deepStrictEqual(grantLines(trusted.files), ['greeter: grant (none) → trusted'])

            const again = yield* install()
            assert.deepStrictEqual(grantLines(again.files), [], 'an unchanged grant reports nothing')

            const lock = yield* readLock(path.join(dirs.home, 'plugins.lock.json'))
            assert.deepStrictEqual(lock.plugins['greeter']?.grant, ['trusted'], 'a reinstall without --grant keeps what the user granted')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
