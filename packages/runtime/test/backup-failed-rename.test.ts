import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { installationBackup, local, type ProfileOptions, type Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const profile: ProfileOptions = { pluginLoad: 'off' }

/** One process lifetime on `home`, as an entry point runs it. */
const session = <A, E>(options: { readonly home: string; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(profile).pipe(Layer.provide(environment({ MAOCODE_HOME: options.home })))))

/** A home with a config, next to an empty destination directory, both under one scratch root. */
const fixture = Effect.gen(function* () {
  const path = yield* Path.Path
  const dirs = yield* scratch
  yield* dirs.writeJson(dirs.installationFile, { secrets: { openai: 'MY_OPENAI_KEY' }, approvals: { mode: 'ask' } })
  const destination = path.join(dirs.home, '..', 'destination')
  return { dirs, destination }
})

describe('installation backup staging', () => {
  it.live(
    'a refused rename fails typed, keeps the destination and leaves no staged copy beside it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { dirs, destination } = yield* fixture
        const archive = path.join(destination, 'taken.tar.gz')
        // A directory at the archive path makes the final rename refuse for real (EISDIR on POSIX).
        yield* fs.makeDirectory(archive, { recursive: true })
        yield* fs.writeFileString(path.join(archive, 'kept.txt'), 'the destination is untouched')

        const error = yield* session({
          home: dirs.home,
          use: Effect.flatMap(Kernel, kernel => kernel.invoke(installationBackup, { out: archive })),
        }).pipe(Effect.flip)

        assert.strictEqual(error._tag, 'BackupFailed')
        assert.include(error.message, 'could not write the archive')
        assert.deepStrictEqual(yield* fs.readFileString(path.join(archive, 'kept.txt')), 'the destination is untouched')
        assert.deepStrictEqual(
          [...(yield* fs.readDirectory(destination))].sort(),
          ['taken.tar.gz'],
          'the failed attempt leaves no .partial file or stage directory beside the destination',
        )
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Two runtime boots on a real SQLite file (the failed backup, and the assertions after it).
    10_000,
  )
})
