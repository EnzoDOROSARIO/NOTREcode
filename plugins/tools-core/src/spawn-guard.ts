import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option, Schema } from 'effect'
import { CommandLimitReached } from './contracts.ts'

const GuardLimit = Schema.Struct({
  command: Schema.String,
  max: Schema.Int,
  mode: Schema.Literals(['refuse', 'queue']),
  waitMs: Schema.Int,
})

const GuardAcquireResult = Schema.Union([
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

const decodeGuard = Schema.decodeUnknownOption(GuardAcquireResult)

/**
 * Claims a spawn slot from the processes plugin's guard before spawning. An installation without that plugin (or without
 * any matching limit) answers `Unlimited`, so the spawn proceeds exactly as before.
 */
export const acquireShellSlot = (command: string): Effect.Effect<string | undefined, CommandLimitReached, Kernel> =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const raw = yield* kernel.invokeEncoded('processes.guardAcquire', { command }).pipe(Effect.option)
    if (Option.isNone(raw)) return undefined
    const decided = decodeGuard(raw.value)
    if (Option.isNone(decided)) return undefined
    const outcome = decided.value
    if (outcome._tag === 'Unlimited') return undefined
    if (outcome._tag === 'Refused')
      return yield* new CommandLimitReached({
        command: outcome.command,
        limit: outcome.limit.command,
        max: outcome.limit.max,
        running: outcome.running,
        reason: outcome.reason,
        message: outcome.message,
        hint: outcome.hint,
      })
    return outcome.ticket
  })

/** Frees the slot once the child is gone; a missing guard plugin is a no-op. */
export const releaseShellSlot = (ticket: string): Effect.Effect<void> =>
  Effect.serviceOption(Kernel).pipe(
    Effect.flatMap(option => (Option.isNone(option) ? Effect.void : option.value.invokeEncoded('processes.guardRelease', { ticket }).pipe(Effect.ignore))),
  )
