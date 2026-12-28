import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { human } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import { TestClock } from 'effect/testing'
import { backupPlugin } from '../src/index.ts'
import { installationRecentBackup } from '../src/backup-contracts.ts'
import { platform } from './harness.ts'

const local = withInvocation(human('local'))

/** Writes `<archive>.verified.json` for an archive as it is now (its size, a pinned mtime), with the check the caller names or none. */
const recordOf = (archive: string, checked: { readonly check?: 'quick' | 'full' }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const size = Number((yield* fs.stat(archive)).size)
    const pinned = new Date(1_796_000_000_000)
    yield* fs.utimes(archive, pinned, pinned)
    yield* fs.writeFileString(
      `${archive}.verified.json`,
      `${JSON.stringify({ createdAt: 1_796_000_000_000, sha256: 'b'.repeat(64), bytes: size, mtime: 1_796_000_000_000, ...checked })}\n`,
    )
  })

describe('the keep rule of the gate backups', () => {
  it.effect(
    'three verified backups with keep 2 leave the newest two; a failed backup removes nothing; what is not a verified backup stays',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-keep-rule-' })
        const dataDir = path.join(home, 'data')
        const sqlite = path.join(dataDir, 'notrecode.sqlite')
        yield* fs.makeDirectory(dataDir, { recursive: true })
        const gateDir = path.join(home, 'backups', 'gate')
        const listing = Effect.map(fs.readDirectory(gateDir).pipe(Effect.orElseSucceed(() => [])), names => names.toSorted())

        yield* Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse('2026-12-01T00:00:00Z'))
          // What the gate must never count or remove: a matching name with no record, an archive whose record names no check,
          // and a stranger's file in the same folder.
          yield* fs.makeDirectory(gateDir, { recursive: true })
          const unrecorded = 'notrecode-20261120T000000Z.tar.gz'
          const unchecked = 'notrecode-20261130T230000Z.tar.gz'
          const stranger = 'holiday.jpg'
          yield* fs.writeFileString(path.join(gateDir, unrecorded), 'not an archive, and no record either')
          yield* fs.writeFileString(path.join(gateDir, unchecked), 'an archive nobody checked')
          yield* recordOf(path.join(gateDir, unchecked), {})
          yield* fs.writeFileString(path.join(gateDir, stranger), 'a photograph')

          const kernel = yield* makeKernel([backupPlugin({ home, dataDir, sqlite, expose: false })])
          const recent = kernel.invoke(installationRecentBackup, { maxAgeHours: 24 }).pipe(local)
          const taken: Array<string> = []
          for (const _ of [1, 2, 3]) {
            yield* TestClock.adjust('25 hours')
            const next = yield* recent
            assert.isTrue(next.taken)
            taken.push(path.basename(next.archive))
          }
          const kept = taken.slice(1)
          assert.deepStrictEqual(
            yield* listing,
            [...kept.flatMap(name => [name, `${name}.verified.json`]), stranger, unchecked, `${unchecked}.verified.json`, unrecorded].toSorted(),
            'the newest two verified backups stay, with their records; the three kinds that are not verified stay as they were',
          )

          // A backup that fails before it writes anything removes nothing: the live database cannot be read here.
          const before = yield* listing
          yield* TestClock.adjust('25 hours')
          yield* fs.rename(sqlite, `${sqlite}.moved`)
          const failure = yield* recent.pipe(Effect.flip)
          assert.include(failure.message, `could not read ${sqlite}`)
          assert.deepStrictEqual(yield* listing, before, 'a failed backup changes no name in the gate folder')
          yield* fs.rename(`${sqlite}.moved`, sqlite)
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: sqlite })))
      }).pipe(Effect.provide(platform)),
    // Three real backups, each a VACUUM INTO and an archive written and read back.
    60_000,
  )
})
