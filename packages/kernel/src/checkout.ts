import { Effect, FileSystem, Option, Path } from 'effect'

/** The file that marks a NOTREcode checkout: the CLI's build script, at the root of one. */
const marker = 'apps/cli/build.ts'

/**
 * The directories already answered, by the directory asked about: a checkout cannot move under a running process, so
 * every plugin that asks at boot reads one answer instead of walking the tree again.
 */
const answered = new Map<string, Option.Option<string>>()

/**
 * The nearest directory at or above `start` that holds a NOTREcode checkout's marker, or `none` for a release, a bundle
 * or an installed plugin.
 *
 * Three plugins ask this while they set up (`fork-sync`, `plugin-manager`, `toolchain`), and each used to carry its own
 * copy of the walk. The walk's own probe then sat in front of hundreds of unit files: on the lander's record of
 * 2026-12-08 `test-select --advise` ranked `apps/cli/build.ts` first with 463 files and 2 507 s of reruns, because every
 * boot that touched one of those plugins probed it four times over, once per ancestor. Nothing imported it.
 *
 * The answer is kept per directory, and only when a checkout was found: a directory that gains one later (a scratch tree
 * a test builds, an installed tree that becomes a checkout) still answers.
 */
export const checkoutAbove = (start: string): Effect.Effect<Option.Option<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const known = answered.get(start)
    if (known !== undefined) return known
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const visited: Array<string> = []
    let directory = start
    while (true) {
      const cached = answered.get(directory)
      if (cached !== undefined) {
        for (const each of visited) answered.set(each, cached)
        return cached
      }
      visited.push(directory)
      if (yield* fs.exists(path.join(directory, marker)).pipe(Effect.orElseSucceed(() => false))) {
        const found = Option.some(directory)
        for (const each of visited) answered.set(each, found)
        return found
      }
      const parent = path.dirname(directory)
      if (parent === directory) return Option.none()
      directory = parent
    }
  }).pipe(Effect.withSpan('checkout find'))

/**
 * The checkout the module at `from` runs from, from its own `import.meta.url`: `null` for a release, a bundle or an
 * installed plugin. A module URL that cannot be read as a path answers `null`, never a guessed directory.
 */
export const checkoutOf = (from: string): Effect.Effect<string | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const here = yield* path.fromFileUrl(new URL('.', from)).pipe(Effect.option)

    if (Option.isNone(here)) return null
    return Option.getOrNull(yield* checkoutAbove(here.value))
  }).pipe(Effect.withSpan('checkout of'))
