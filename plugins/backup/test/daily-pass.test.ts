import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { healthReport, type HealthReportInput } from '@notrecode/runtime-contracts/health'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Clock, Effect, FileSystem, Path, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { ArchiveInvalid } from '../src/backup-archive-error.ts'
import { backupPlugin } from '../src/index.ts'
import { BackupFailed, installationRecentBackup } from '../src/backup-contracts.ts'
import { DailyBackup } from '../src/daily-backup.ts'
import { platform } from './harness.ts'

const local = withInvocation(human('local'))

const hour = 60 * 60 * 1000
/** The week the Health page waits before it tells a problem that stays again. */
const weekMillis = 7 * 24 * hour
const overdueProblem = 'There is no checked backup from the last two days.'
const waitingProblem = 'A copy of the database did not pass its check, so no new backup is made.'

/**
 * A stand-in for the Health operation alone: it records what `reportHealth` sends. Folding and notifying are the health
 * plugin's; this test checks what the daily pass says.
 */
const recorder = (reports: Array<HealthReportInput>) =>
  definePlugin({
    id: 'health-recorder-fixture',
    version: '1.0.0',
    operations: [healthReport],
    setup: Effect.succeed([
      contribute(healthReport).impl({
        name: 'record',
        run: input =>
          Effect.sync(() => {
            reports.push(input)
            return {
              entry: {
                key: `${input.source}|${input.problem}`,
                source: input.source,
                problem: input.problem,
                hint: input.hint,
                state: input.status === 'recovered' ? 'recovered' : 'failing',
                count: 1,
                firstAt: 0,
                lastAt: 0,
                lastError: input.error ?? null,
                notifiedAt: null,
              },
              notified: false,
            }
          }),
      }),
    ]),
  })

/** The newest verified backup was made `hours` before the clock now says. */
const newestAgo = (hours: number) => Effect.map(Clock.currentTimeMillis, now => now - hours * hour)

const failing = (reason?: 'unverified-copy-waiting') =>
  Effect.fail(new BackupFailed({ message: 'the copy did not finish', hint: 'Retry.', ...(reason === undefined ? {} : { reason }) }))

describe('the daily backup pass', () => {
  it.effect(
    'a backup of today is reused: the pass takes none and tells Health that the day recovered',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-daily-pass-' })
        const dataDir = path.join(home, 'data')
        const sqlite = path.join(dataDir, 'notrecode.sqlite')
        yield* fs.makeDirectory(dataDir, { recursive: true })
        const reports: Array<HealthReportInput> = []
        yield* Effect.gen(function* () {
          // The child that writes the backup reads the machine's clock: from an older one its backup would lie in the future.
          yield* TestClock.setTime(yield* TestClock.withLive(Clock.currentTimeMillis))
          const kernel = yield* makeKernel([backupPlugin({ home, dataDir, sqlite, expose: false }), recorder(reports)])
          const today = kernel.invoke(installationRecentBackup, { maxAgeHours: 23 }).pipe(
            local,
            // The pass knows the backup's own errors; a refusal of the kernel itself is a broken test.
            Effect.catch(error => (Schema.is(BackupFailed)(error) || Schema.is(ArchiveInvalid)(error) ? Effect.fail(error) : Effect.die(error))),
          )
          const pass = () => DailyBackup.pass({ recent: today, newestVerified: newestAgo(0) }).pipe(Effect.provideService(Kernel, kernel), local)

          const first = yield* pass()
          assert.isTrue(first.taken)
          yield* TestClock.adjust('1 hour')
          const again = yield* pass()
          assert.isFalse(again.taken, 'the second pass reuses the backup of today')
          assert.strictEqual(again.archive, first.archive)
          assert.deepStrictEqual(
            reports.map(each => [each.source, each.status]),
            [
              ['backup.daily', 'recovered'],
              ['backup.daily', 'recovered'],
              ['backup.daily', 'recovered'],
              ['backup.daily', 'recovered'],
            ],
          )
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: sqlite })))
      }).pipe(Effect.provide(platform)),
    // Two real backups, each a VACUUM INTO and an archive written and read back.
    60_000,
  )

  it.effect('a failure under two days old tells Health nothing; over two days it does; a success afterwards reports recovered', () =>
    Effect.gen(function* () {
      const reports: Array<HealthReportInput> = []
      yield* TestClock.setTime(Date.parse('2026-12-01T00:00:00Z'))
      const kernel = yield* makeKernel([recorder(reports)])
      const run = (recent: Effect.Effect<{ readonly archive: string; readonly taken: boolean }, BackupFailed>, newest: Effect.Effect<number>) =>
        DailyBackup.pass({ recent, newestVerified: newest }).pipe(Effect.provideService(Kernel, kernel), local, Effect.flip)

      yield* run(failing(), newestAgo(1))
      assert.deepStrictEqual(reports, [], 'a day within two days of a checked backup is only logged')

      yield* run(failing(), newestAgo(49))
      assert.lengthOf(reports, 1)
      assert.include(reports[0], { source: 'backup.daily', problem: overdueProblem, hint: 'Retry.', notifyEveryMillis: weekMillis })

      const ok = { archive: '/home/backups/gate/notrecode-20261201T000000Z.tar.gz', taken: false }
      yield* DailyBackup.pass({ recent: Effect.succeed(ok), newestVerified: newestAgo(0) }).pipe(Effect.provideService(Kernel, kernel), local)
      assert.deepStrictEqual(
        reports.slice(1).map(each => [each.source, each.problem, each.status]),
        [
          ['backup.daily', overdueProblem, 'recovered'],
          ['backup.daily', waitingProblem, 'recovered'],
        ],
      )
    }).pipe(Effect.provide(platform)),
  )

  it.effect('a copy that did not pass its check is told to Health at once, with a week between notices', () =>
    Effect.gen(function* () {
      const reports: Array<HealthReportInput> = []
      yield* TestClock.setTime(Date.parse('2026-12-01T00:00:00Z'))
      const kernel = yield* makeKernel([recorder(reports)])
      // The text `copy-take.ts` gives for this refusal; the real one is in `database-copy.system.test.ts`.
      const refusal = new BackupFailed({
        message: 'no new copy was made, because this one is not verified: 20261201T000000Z-abcd1234',
        hint: 'Look at that copy, then move its folder away or delete it, and start the backup again. The verified backups are untouched.',
        reason: 'unverified-copy-waiting',
      })
      yield* DailyBackup.pass({ recent: Effect.fail(refusal), newestVerified: newestAgo(0) }).pipe(Effect.provideService(Kernel, kernel), local, Effect.ignore)
      assert.lengthOf(reports, 1)
      assert.include(reports[0], { source: 'backup.daily', problem: waitingProblem, notifyEveryMillis: weekMillis })
      assert.include(reports[0]?.error ?? '', '20261201T000000Z-abcd1234', 'the error names the copy')
    }).pipe(Effect.provide(platform)),
  )
})
