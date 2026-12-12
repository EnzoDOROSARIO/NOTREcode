import { Context, Effect } from 'effect'
import { failure, type CliFailure } from './errors.ts'

/**
 * What a contributed command needs from the installation it runs in and cannot reach from a plugin: the home directory
 * this machine keeps its files in, and the CLI's own command manifest, which only the app computes. A command that boots
 * gets this from the profile it boots with; `boot: 'none'` gets none, and reaching for one is its bug (it declared it
 * needs no installation at all).
 */
export interface CliInstallationShape {
  /** This installation's home (`notre status` prints it): where a command writes what belongs to this machine. */
  readonly home: string
  /**
   * Rewrite the generated-command manifest from what just loaded, so the next `notre --help` lists it. A change made on
   * another installation's server leaves this one's manifest alone: the caller's own help follows from its own profile.
   */
  readonly refreshManifest: Effect.Effect<void>
  /**
   * The `notre <path> (…) dropped: …` lines for the exposed operations `ids` names, from this CLI's own manifest: over
   * `--remote` they still describe what this installation generates, which is what the caller is about to read.
   */
  readonly manifestDiagnostics: (ids: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<string>>
}

/** A bootless Context.Reference default of `undefined`: the command declared it boots nothing, so no installation is here. */
export const CliInstallation = Context.Reference<CliInstallationShape | undefined>('notrecode/cli/CliInstallation', {
  defaultValue: () => undefined,
})

/** The installation of a command that boots one, or the failure that says the command broke its own `boot: 'none'` promise. */
export const installationOf: Effect.Effect<CliInstallationShape, CliFailure> = Effect.flatMap(CliInstallation, installation =>
  installation === undefined
    ? Effect.fail(
        failure(
          'this command reads an installation it never booted',
          'Report it: the command declared `boot: none` in its `prepare` and then read the home or the command manifest.',
        ),
      )
    : Effect.succeed(installation),
)
