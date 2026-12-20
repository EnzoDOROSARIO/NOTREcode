import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Schema } from 'effect'

/** A deleting pass refused: no verified backup younger than the limit, and none could be taken. */
class BackupGateRefused extends Schema.TaggedError<BackupGateRefused>()('BackupGateRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const RecentBackup = Schema.Struct({ archive: Schema.String, createdAt: Schema.Int, taken: Schema.Boolean })

const decodeRecentBackup = Schema.decodeUnknownEffect(RecentBackup)

/**
 * Before a pass deletes rows for good: a verified backup younger than `maxAgeHours`, reused or taken now
 * (`installation.recentBackup`). Called by id, so a plugin need not depend on the backup plugin; without it, or when
 * no backup verifies, the pass is refused.
 */
export const ensureRecentBackup = Effect.fn('recent backup ensure')(function* (options: { readonly maxAgeHours: number }) {
  const kernel = yield* Kernel
  return yield* kernel.invokeEncoded('installation.recentBackup', { maxAgeHours: options.maxAgeHours }).pipe(
    Effect.flatMap(decodeRecentBackup),
    Effect.mapError(
      error =>
        new BackupGateRefused({
          message: `no verified backup younger than ${options.maxAgeHours} h, and none could be taken: ${error.message}`,
          hint: 'Run `notre backup create`, check it with `notre backup preview <archive>`, then retry.',
        }),
    ),
  )
})
