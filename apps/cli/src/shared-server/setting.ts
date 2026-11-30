/* oxlint-disable antislop/no-export-bag -- the settings seam a pre-boot surface reads: `commands/repl.ts` resolves the installation home before the runtime exists, and the mode beside it is read by the same entry points; one rule for the home, no class to nest through. */
import { CliFileSettings } from '@maocode/runtime-contracts/cli-settings'
import { Effect, FileSystem, Option, Path, type PlatformError, Schema } from 'effect'

type SharedServerMode = 'off' | 'attach' | 'auto'

const modeFrom = (value: string | undefined): SharedServerMode | undefined => (value === 'off' || value === 'attach' || value === 'auto' ? value : undefined)

/**
 * Which of the three an entry point runs: `MAOCODE_SHARED_SERVER` (a bogus value is ignored) over `cli.sharedServer`
 * over `auto`. Pure, so a test pins the precedence without a config file.
 */
export const sharedServerMode = (options: { readonly env?: string | undefined; readonly file?: string | undefined }): SharedServerMode =>
  modeFrom(options.env) ?? modeFrom(options.file) ?? 'auto'

/**
 * The installation home, resolved without importing the runtime: `MAOCODE_HOME`, else `$HOME/.maocode`. Exported for the
 * surfaces that read it before a boot (`commands/repl.ts` draws its prompt first), so both agree on one rule.
 */
export const installationHome = (env: Readonly<Record<string, string | undefined>>, path: Path.Path): string | undefined => {
  const explicit = env['MAOCODE_HOME']
  if (explicit !== undefined && explicit !== '') return path.resolve(explicit)
  const home = env['HOME']
  return home === undefined || home === '' ? undefined : path.join(home, '.maocode')
}

const ConfigFile = Schema.fromJsonString(Schema.Struct({ cli: Schema.optionalKey(CliFileSettings) }))

const sharedServerIn = (text: string): string | undefined => {
  const decoded = Schema.decodeUnknownOption(ConfigFile)(text)
  if (Option.isNone(decoded)) {
    // A config file that does not decode never keeps the REPL from starting; the runtime reports it when one boots.
    return undefined
  }
  return decoded.value.cli?.sharedServer
}

/**
 * This installation's mode: `<home>/config.json` read without booting a runtime, with `MAOCODE_SHARED_SERVER` winning.
 * An absent or invalid value means `auto`; a file that cannot be read for another reason fails, so the caller can print
 * its hint and run in-process.
 */
export const readSharedServerSetting = (options: {
  readonly home?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>>
}): Effect.Effect<SharedServerMode, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const env = options.env ?? {}
    const home = options.home ?? installationHome(env, path)
    if (home === undefined) return 'auto'
    const text = yield* fs.readFileString(path.join(home, 'config.json')).pipe(
      Effect.catchIf(
        error => error.reason._tag === 'NotFound',
        () => Effect.succeed(undefined),
      ),
    )
    return sharedServerMode({ env: env['MAOCODE_SHARED_SERVER'], file: text === undefined ? undefined : sharedServerIn(text) })
  })
