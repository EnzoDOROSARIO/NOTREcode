import { Clock, Effect, FileSystem, Path } from 'effect'

/**
 * Where a scope's tsbuildinfo survives a fresh checkout: the workspace store tsrs writes stays
 * `node_modules/.cache/notrecode-typecheck/<scope>.tsbuildinfo`, and this host cache mirrors the last green one
 * (`NOTRECODE_TYPECHECK_STATE_DIR`, else `$XDG_CACHE_HOME/notrecode/typecheck-state/<scope>.tsbuildinfo`, else
 * `~/.cache/notrecode/typecheck-state`). A fleet worker materializes a new snapshot directory per run, so the cache is
 * what lets its second (warm) and one-file-change runs reuse tsrs' incremental state. Copying is best effort: a missing
 * or unreadable state only costs a cold check.
 */
export class TypecheckState {
  private constructor() {}

  /** The per-user build-state directory, or `undefined` when the environment names no home. */
  static readonly directoryOf = (env: Readonly<Record<string, string | undefined>>): string | undefined => {
    const given = env['NOTRECODE_TYPECHECK_STATE_DIR']
    if (given !== undefined && given !== '') return given
    const cache = env['XDG_CACHE_HOME']
    if (cache !== undefined && cache !== '') return `${cache}/notrecode/typecheck-state`
    const home = env['HOME']
    return home === undefined || home === '' ? undefined : `${home}/.cache/notrecode/typecheck-state`
  }

  /** Seed the workspace store from the host cache when the workspace has no buildinfo yet. Answers whether it copied. */
  static readonly restore = Effect.fn('typecheck state restore')(function* (input: { readonly workspaceFile: string; readonly cacheFile: string }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const present = yield* fs.exists(input.workspaceFile).pipe(Effect.orElseSucceed(() => false))
    if (present) return false
    const cached = yield* fs.exists(input.cacheFile).pipe(Effect.orElseSucceed(() => false))
    if (!cached) return false
    yield* fs.makeDirectory(path.dirname(input.workspaceFile), { recursive: true }).pipe(Effect.ignore)
    return yield* fs.copyFile(input.cacheFile, input.workspaceFile).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )
  })

  /** Mirror a freshly written workspace buildinfo to the host cache through a temporary file and a rename. */
  static readonly save = Effect.fn('typecheck state save')(function* (input: { readonly workspaceFile: string; readonly cacheFile: string }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const present = yield* fs.exists(input.workspaceFile).pipe(Effect.orElseSucceed(() => false))
    if (!present) return false
    yield* fs.makeDirectory(path.dirname(input.cacheFile), { recursive: true }).pipe(Effect.ignore)
    const temporary = `${input.cacheFile}.${String(yield* Clock.currentTimeMillis)}.tmp`
    const copied = yield* fs.copyFile(input.workspaceFile, temporary).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )
    if (!copied) return false
    return yield* fs.rename(temporary, input.cacheFile).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )
  })
}
