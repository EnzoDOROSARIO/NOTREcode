import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, FileSystem, Logger, Option, Path, Schema, type Scope } from 'effect'
import { ServedAddress, served } from '../src/served.ts'

/**
 * `<home>/servers/served.json` is how everything else finds the running `mao serve`: `mao web login` mints a link from it,
 * `mao serve restart` waits for the successor to record itself in it, and a second `mao serve` reads it to tell a home it
 * already serves from one an older build holds. A record that is silently not written leaves those commands waiting on a
 * file that never appears (five minutes of `serve restart` on 2026-12-07), and a stop that removes a successor's record
 * leaves a home that serves and claims nobody does.
 */

/** A case over real files and the real host, with the layers a `mao` command runs on. */
const live = (name: string, test: () => Effect.Effect<void, unknown, FileSystem.FileSystem | Path.Path | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-served-record-' })
  const home = path.join(root, 'home')
  yield* fs.makeDirectory(home, { recursive: true })
  return { fs, path, home, recordFile: path.join(home, 'servers', 'served.json') }
})

/** Every warning the effect logs, so a failure the code reports can be asserted instead of only printed. */
const warningsOf = (effect: Effect.Effect<void, never, FileSystem.FileSystem | Path.Path>) =>
  Effect.gen(function* () {
    const warnings: Array<string> = []
    const logger = Logger.make<unknown, void>(({ logLevel, message }) => {
      if (logLevel === 'Warn' || logLevel === 'Error' || logLevel === 'Fatal') warnings.push(String(message))
    })
    yield* effect.pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })))
    return [...warnings]
  })

const decode = (text: string) => Schema.decodeUnknownSync(Schema.fromJsonString(ServedAddress))(text)

describe('the address file a `mao serve` records', () => {
  live(
    'a record that cannot be written is reported, not swallowed',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // A file where the `servers` directory goes: the write fails the way it would on a home whose disk went read-only.
        yield* dirs.fs.writeFileString(dirs.path.join(dirs.home, 'servers'), '')
        const warnings = yield* warningsOf(served.record({ home: dirs.home, url: 'http://127.0.0.1:7340' }))
        assert.lengthOf(warnings, 1, 'a record that could not be written says so instead of leaving the next command waiting')
        assert.include(warnings[0], dirs.recordFile)
        const written = yield* dirs.fs.readFileString(dirs.recordFile).pipe(Effect.option)
        assert.isTrue(Option.isNone(written), 'nothing claims an address this home does not record')
      }),
    // Under the unit project's budget: two effects and a temp directory.
    10_000,
  )

  live(
    'the record names the pid that serves it and the address it bound, and a stop removes only its own',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const host = yield* Host
        yield* served.record({ home: dirs.home, url: 'http://127.0.0.1:7340/' })
        const mine = decode(yield* dirs.fs.readFileString(dirs.recordFile))
        assert.strictEqual(mine.pid, host.pid)
        assert.strictEqual(mine.url, 'http://127.0.0.1:7340', 'the recorded address never keeps a trailing slash')

        // A successor that recorded itself while this server drained: a stop must hand that record back, not delete it.
        const successor = { ...mine, pid: host.pid + 1 }
        yield* dirs.fs.writeFileString(dirs.recordFile, JSON.stringify(successor))
        yield* served.forget(dirs.home)
        assert.isTrue(yield* dirs.fs.exists(dirs.recordFile), 'another server’s record survives this one stopping')
        assert.strictEqual(decode(yield* dirs.fs.readFileString(dirs.recordFile)).pid, successor.pid)

        yield* dirs.fs.writeFileString(dirs.recordFile, JSON.stringify(mine))
        yield* served.forget(dirs.home)
        assert.isFalse(yield* dirs.fs.exists(dirs.recordFile), 'this server’s own record goes when it stops')
        assert.isFalse(
          Option.isSome(
            yield* dirs.fs
              .readDirectory(dirs.path.dirname(dirs.recordFile))
              .pipe(Effect.map(names => Option.fromNullishOr(names.find(name => name.includes('stopping'))))),
          ),
          'the stop leaves no `served.json.<pid>.stopping` behind',
        )
      }),
    10_000,
  )
})
