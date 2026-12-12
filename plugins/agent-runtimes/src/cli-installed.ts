import { findOnPath } from '@notrecode/runtime-contracts/which'
import { Effect, type FileSystem, Option, type Path, PlatformError } from 'effect'

/**
 * Whether this machine can start an external agent's CLI: an absolute path that exists, or a bare name an executable on
 * `PATH` answers. Reads the file system only, so `agents.list` can say which CLI agents a person has without starting one.
 */
export const cliInstalled =
  (deps: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path }) =>
  (binary: string): Effect.Effect<boolean> =>
    deps.path.isAbsolute(binary)
      ? deps.fs.exists(binary).pipe(Effect.catchIf(PlatformError.isPlatformError, () => Effect.succeed(false)))
      : Effect.map(findOnPath(deps)(binary), Option.isSome)
