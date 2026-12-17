import { Duration, Effect, Schedule, Schema } from 'effect'
import type { UpdateApplied } from './contracts.ts'

/**
 * What the server does once `installation.update` moved the checkout and built it (owner 2026-12-17): restart onto the
 * new build once no run is driving (`idle`, the default), restart right away (`immediately`: `serve.restart` still hands
 * CLI turns over through their keepers and lets every other run finish its step), or leave the restart to a person.
 */
export const AutoRestart = Schema.Literals(['idle', 'immediately', 'off'])
export type AutoRestart = typeof AutoRestart.Type

/** An update that moved the checkout and ran every step is worth restarting for; a failed build is not. */
export const restartsAfter = (applied: UpdateApplied) => applied.problem === null && applied.from !== applied.to

/**
 * Waits, in `idle` mode, until `driving` answers no run, then runs `restart`. `driving` reads the runs this server holds a
 * lease on (`runs.driving`); a failed read counts as busy, so a broken read never cuts a turn.
 */
export const restartWhenIdle = Effect.fn('installation auto-restart')(function* <E, R1, R2>(input: {
  readonly mode: Exclude<AutoRestart, 'off'>
  readonly driving: Effect.Effect<ReadonlyArray<string>, E, R1>
  readonly restart: Effect.Effect<void, never, R2>
  readonly checkEvery: Duration.Input
}) {
  if (input.mode === 'idle')
    yield* input.driving.pipe(
      Effect.orElseSucceed((): ReadonlyArray<string> => ['unreadable']),
      Effect.repeat({ schedule: Schedule.spaced(input.checkEvery), until: runs => runs.length === 0 }),
    )
  yield* input.restart
})
