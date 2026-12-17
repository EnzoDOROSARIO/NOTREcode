import { Duration, Effect, Schedule, Schema } from 'effect'
import type { UpdateApplied, UpdateStatus } from './contracts.ts'

/**
 * What the server does once `installation.update` moved the checkout and built it (owner 2026-12-17): restart onto the
 * new build once no run is driving (`idle`, the default), restart right away (`immediately`: `serve.restart` still hands
 * CLI turns over through their keepers and lets every other run finish its step), or leave the restart to a person.
 */
export const AutoRestart = Schema.Literals(['idle', 'immediately', 'off'])
export type AutoRestart = typeof AutoRestart.Type

/**
 * What sends the server looking for a build to restart onto (owner 2026-12-17): an `installation.update` someone ran
 * (`update`), or also a land that moved the followed branch (`land`): the server fetches every few minutes and, once the
 * branch moved and the checkout can follow it, updates onto it, then restarts as `autoRestart` says.
 */
export const AutoRestartOn = Schema.Literals(['update', 'land'])
export type AutoRestartOn = typeof AutoRestartOn.Type

/**
 * The installed checkout following `main` follows its lands unless configured otherwise (owner 2026-12-17). Installed means
 * the server runs from the checkout `updates.checkout` names: a dev server in a thread workspace never updates itself,
 * whatever branch it follows; nor does any other branch.
 */
export const autoRestartOnFor = (input: {
  readonly configured: AutoRestartOn | undefined
  readonly branch: string
  readonly installed: boolean
}): AutoRestartOn => input.configured ?? (input.installed && input.branch === 'main' ? 'land' : 'update')

/** A fetched branch the checkout is behind and can follow by itself: local edits or a diverged history leave it to a person. */
const landedOnBranch = (status: UpdateStatus) => status.behind > 0 && status.canApply

/**
 * One look for a land: fetch, and when the followed branch moved and the checkout can follow it, update onto it and hand
 * the result to `restart`. A fetch or an update that fails is logged and the next look tries again.
 */
export const followLand = Effect.fn('installation follow land')(function* <E, R>(input: {
  readonly fetch: Effect.Effect<UpdateStatus, E, R>
  readonly apply: Effect.Effect<UpdateApplied, E, R>
  readonly restart: (applied: UpdateApplied) => Effect.Effect<void, never, R>
}) {
  yield* Effect.gen(function* () {
    const status = yield* input.fetch
    if (!landedOnBranch(status)) return
    yield* input.restart(yield* input.apply)
  }).pipe(Effect.catchCause(cause => Effect.logWarning('plugin-manager: looking for a land to update onto failed; the next look retries', cause)))
})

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
