import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { human } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import { TestClock } from 'effect/testing'
import { backupPlugin } from '../src/index.ts'
import { installationBackup, installationRecentBackup } from '../src/backup-contracts.ts'
import { platform } from './harness.ts'

const local = withInvocation(human('local'))

describe('installation.recentBackup', () => {
  it.effect(
    'keeps the two newest gate backups, never removes a backup a person took, and verifies an archive once',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-recent-backup-' })
        const dataDir = path.join(home, 'data')
        const sqlite = path.join(dataDir, 'notrecode.sqlite')
        yield* fs.makeDirectory(dataDir, { recursive: true })
        const gateDir = path.join(home, 'backups', 'gate')
        const gate = Effect.map(fs.readDirectory(gateDir).pipe(Effect.orElseSucceed(() => [])), names => names.toSorted())
        yield* Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse('2026-12-01T00:00:00Z'))
          const kernel = yield* makeKernel([backupPlugin({ home, dataDir, sqlite, expose: false })])
          const recent = kernel.invoke(installationRecentBackup, { maxAgeHours: 24 }).pipe(local)

          const manual = yield* kernel.invoke(installationBackup, {}).pipe(local)
          assert.deepInclude(yield* recent, { archive: manual.archive, taken: false })
          const taken: Array<string> = []
          for (const _ of [1, 2, 3]) {
            yield* TestClock.adjust('25 hours')
            const next = yield* recent
            assert.isTrue(next.taken)
            assert.strictEqual(path.dirname(next.archive), gateDir)
            taken.push(path.basename(next.archive))
          }
          assert.deepStrictEqual(yield* gate, taken.slice(1))
          assert.isTrue(yield* fs.exists(manual.archive))

          // Same size, same mtime, other bytes: an archive checked once is not read again, so it is still the one.
          const newest = path.join(gateDir, taken[2] ?? '')
          const pinned = new Date(1_796_000_000_000)
          yield* fs.utimes(newest, pinned, pinned)
          assert.deepInclude(yield* recent, { archive: newest, taken: false })
          const size = Number((yield* fs.stat(newest)).size)
          yield* fs.writeFile(newest, new Uint8Array(size))
          yield* fs.utimes(newest, pinned, pinned)
          assert.deepInclude(yield* recent, { archive: newest, taken: false })

          // A fresh plugin has checked nothing: the damaged archive fails its checksums and a new one is taken, though
          // an hour old it would still do.
          yield* TestClock.adjust('1 hour')
          const fresh = yield* makeKernel([backupPlugin({ home, dataDir, sqlite, expose: false })])
          const replaced = yield* fresh.invoke(installationRecentBackup, { maxAgeHours: 24 }).pipe(local)
          assert.isTrue(replaced.taken)
          assert.notStrictEqual(replaced.archive, newest)
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: sqlite })))
      }).pipe(Effect.provide(platform)),
    // Five real backups: a VACUUM INTO, a tar.gz written and read back each time.
    60_000,
  )
})
