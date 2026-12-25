import { type HeldStep, HeldSteps } from '@notrecode/storage'
import { Cause, Config, Effect, Option } from 'effect'
import { cliErrors } from './errors.ts'
import { installationHome, served } from './served.ts'

/** The list for the steps this process must not run (`HeldSteps`); `undefined` when no live server holds the home. */
const beside = Effect.gen(function* () {
  const home = yield* Effect.option(installationHome)
  const live = Option.isSome(home) && (yield* served.heldLive(home.value))

  return live ? new Array<HeldStep>() : undefined
})

/**
 * The one way on. An agent does not restart the server the others work on: its tools run there already. The thread in
 * the shell is enough to choose words by, the rights of the call do not depend on it.
 */
const wayOn = Config.option(Config.String('NOTRE_THREAD_ID')).pipe(
  Effect.orElseSucceed(() => Option.none<string>()),
  Effect.map(
    Option.match({
      onNone: () => 'Run `notre serve --restart` to bring the server to this version, then run this command again.',
      onSome: () => 'Agents do not restart the server: use the notrecode MCP tool for this, or try again after the server has restarted by itself.',
    }),
  ),
)

/** Fails when a boot left steps in the list: their plugins, guards included, are missing from that kernel. */
const refuse = (held: ReadonlyArray<HeldStep> | undefined) =>
  held === undefined
    ? Effect.void
    : Effect.suspend(() =>
        held.length === 0
          ? Effect.void
          : Effect.flatMap(wayOn, hint =>
              Effect.fail(
                cliErrors.failure(
                  'the running notre server was started with another version or other plugins, and this command needs database changes that server does not know; nothing was changed',
                  hint,
                ),
              ),
            ),
      )

/** Runs a boot that makes none of the waiting steps and does not mind their plugins being left out. */
const leaving =
  (held: Array<HeldStep> | undefined) =>
  <A, E, R>(boot: Effect.Effect<A, E, R>) =>
    Effect.provideService(boot, HeldSteps, held)

/**
 * Runs a boot with the list set. A boot can also end on what a left-out plugin was needed for, and a store that migrates
 * on first use meets its step inside the call: either way the person reads the held step, not its consequence.
 */
const under =
  (held: Array<HeldStep> | undefined) =>
  <A, E, R>(boot: Effect.Effect<A, E, R>) =>
    boot.pipe(
      leaving(held),
      Effect.catchCause(cause => (Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.andThen(refuse(held), Effect.failCause(cause)))),
    )

export const databaseHold = { beside, refuse, leaving, under }
