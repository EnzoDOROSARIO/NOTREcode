import { reportHealth } from '@notrecode/runtime-contracts/health'
import { Clock, Duration, Effect } from 'effect'
import type { BackupFailed } from './backup-contracts.ts'
import type { ArchiveInvalid } from './backup-archive-error.ts'

/** A verified backup younger than this is today's: a little under a day, so the hour of the backup does not wander. */
const maxAgeMillis = Duration.toMillis('23 hours')

/** One missed day is a full disk or a closed laptop; two are something a person should know. */
const overdueMillis = Duration.toMillis('48 hours')

/** How often a problem that stays is told again. */
const notifyEveryMillis = Duration.toMillis('7 days')

const overdue = { source: 'backup.daily', problem: 'There is no checked backup from the last two days.' }
const waiting = { source: 'backup.daily', problem: 'A copy of the database did not pass its check, so no new backup is made.' }

/**
 * One look of the daily backup: takes one unless today's exists, and tells the Health page what a log line would hide. A
 * copy that is not verified is told at once, because no backup is made until a person decides about it; any other
 * failure once the newest verified backup is two days old, since the next look may well succeed.
 */
const pass = <Taken extends { readonly archive: string; readonly taken: boolean }, E, R, R2>(options: {
  readonly recent: Effect.Effect<Taken, BackupFailed | ArchiveInvalid, R>
  /** When the newest verified backup was made, `undefined` without one. */
  readonly newestVerified: Effect.Effect<number | undefined, E, R2>
}) =>
  options.recent.pipe(
    Effect.tap(backup =>
      Effect.gen(function* () {
        if (backup.taken) yield* Effect.logInfo(`backup: today's backup is ${backup.archive}`)
        yield* reportHealth({ ...overdue, hint: 'Nothing to do.', status: 'recovered' })
        yield* reportHealth({ ...waiting, hint: 'Nothing to do.', status: 'recovered' })
      }),
    ),
    Effect.tapError(error =>
      Effect.gen(function* () {
        yield* Effect.logWarning(`backup: the daily backup failed; it is tried again in ${Duration.format(DailyBackup.every)}: ${error.message}`)
        if ('reason' in error && error.reason === 'unverified-copy-waiting')
          return yield* reportHealth({ ...waiting, hint: error.hint, error: error.message, notifyEveryMillis })
        const newest = yield* Effect.orElseSucceed(options.newestVerified, () => undefined)
        const now = yield* Clock.currentTimeMillis
        if (newest === undefined || now - newest > overdueMillis) yield* reportHealth({ ...overdue, hint: error.hint, error: error.message, notifyEveryMillis })
      }),
    ),
  )

/** The backup taken every day on its own (`backup-plugin.ts` runs it). */
export class DailyBackup {
  /** Looked at four times a day, so a closed laptop or a full disk costs hours and not a day. */
  static readonly every = Duration.hours(6)
  /** After the start's own work, and never in a one-shot command. */
  static readonly startAfter = Duration.minutes(10)
  static readonly maxAgeMillis = maxAgeMillis
  static readonly participant = { id: 'backup:daily', kind: 'service' } as const
  static readonly pass = pass
}
