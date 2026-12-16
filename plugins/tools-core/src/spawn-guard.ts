import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option, Schema } from 'effect'

const GuardLimit = Schema.Struct({
  command: Schema.String,
  max: Schema.Int,
  mode: Schema.Literals(['refuse', 'queue']),
  waitMs: Schema.Int,
})

const SpawnSlotDecision = Schema.Union([
  Schema.TaggedStruct('Granted', { ticket: Schema.String, reused: Schema.Boolean, limit: GuardLimit, running: Schema.Int }),
  Schema.TaggedStruct('Unlimited', {}),
  Schema.TaggedStruct('Refused', {
    command: Schema.String,
    limit: GuardLimit,
    running: Schema.Int,
    reason: Schema.Literals(['limit', 'wait-timeout']),
    message: Schema.String,
    hint: Schema.String,
  }),
])
export type SpawnSlotDecision = typeof SpawnSlotDecision.Type

const decodeDecision = Schema.decodeUnknownOption(SpawnSlotDecision)

/**
 * Claims a spawn slot from the processes plugin's guard before spawning. An installation without that plugin (or without
 * a matching limit) answers `Unlimited`, so the spawn proceeds exactly as before; callers map `Refused` to their own
 * typed failure with the guard's message and recovery hint.
 */
export const claimSpawnSlot = Effect.fn('spawn slot claim')(function* (command: string): Effect.fn.Return<SpawnSlotDecision, never, Kernel> {
  const kernel = yield* Kernel
  const raw = yield* kernel.invokeEncoded('processes.guardAcquire', { command }).pipe(Effect.option)
  if (Option.isNone(raw)) return { _tag: 'Unlimited' } as const
  const decided = decodeDecision(raw.value)
  if (Option.isNone(decided)) return { _tag: 'Unlimited' } as const

  return decided.value
})

/** Frees the slot once the child is gone; a missing guard plugin is a no-op. */
export const releaseSpawnSlot = (ticket: string): Effect.Effect<void> =>
  Effect.serviceOption(Kernel).pipe(
    Effect.flatMap(option => (Option.isNone(option) ? Effect.void : option.value.invokeEncoded('processes.guardRelease', { ticket }).pipe(Effect.ignore))),
  )
