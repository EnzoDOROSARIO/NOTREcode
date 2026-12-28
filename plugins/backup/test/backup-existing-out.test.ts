import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { local, type ProfileOptions, type Runtime } from '@notrecode/runtime'
import { BackupFailed, installationBackup } from '../src/backup-contracts.ts'
import { environment, platform, scratch } from './harness.ts'

const profile: ProfileOptions = { pluginLoad: 'off' }

/** One process lifetime on `home`, as an entry point runs it. */
const session = <A, E>(options: { readonly home: string; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

describe('installation backup with an --out that exists', () => {
  it.live(
    'refuses a name that is taken: the file and its record keep their bytes, and no staging directory appears beside them',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, { secrets: { openai: 'MY_OPENAI_KEY' }, approvals: { mode: 'ask' } })
        const destination = path.join(dirs.home, '..', 'destination')
        yield* fs.makeDirectory(destination, { recursive: true })
        const archive = path.join(destination, 'kept.tar.gz')
        const record = `${archive}.verified.json`
        const archiveBytes = 'the last good backup, not to be replaced'
        const recordText = `${JSON.stringify({ createdAt: 1_796_000_000_000, sha256: 'a'.repeat(64), check: 'quick', bytes: archiveBytes.length, mtime: 1_796_000_000_000 })}\n`
        yield* fs.writeFileString(archive, archiveBytes)
        yield* fs.writeFileString(record, recordText)
        const before = [...(yield* fs.readDirectory(destination))].sort()

        const failure = yield* session({
          home: dirs.home,
          use: Effect.flatMap(Kernel, kernel => kernel.invoke(installationBackup, { out: archive })),
        }).pipe(Effect.flip)

        if (!Schema.is(BackupFailed)(failure)) assert.fail(`expected a typed BackupFailed, got ${String(failure)}`)
        assert.include(failure.message, `${archive} exists already`)
        assert.strictEqual(yield* fs.readFileString(archive), archiveBytes, 'the archive keeps its bytes')
        assert.strictEqual(yield* fs.readFileString(record), recordText, 'its record keeps its bytes')
        assert.deepStrictEqual([...(yield* fs.readDirectory(destination))].sort(), before, 'nothing is added beside it')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Two runtime boots on a real SQLite file. 10 s was not enough on a loaded fleet host (landing gate, 2026-12-24).
    30_000,
  )
})
