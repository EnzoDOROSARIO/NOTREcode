import { Config, Effect, FileSystem, Option, Path } from 'effect'

const sourceStamp = '.source-commit'

/**
 * The commit the web build on disk was built from, as its `.source-commit` says: `None` for a binary's embedded map (no
 * dist directory to read), a build without the stamp, or no build at all. A server compares it with its own.
 */
export const webBuildCommit: Effect.Effect<Option.Option<string>, never, FileSystem.FileSystem | Path.Path> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const override = yield* Config.option(Config.String('NOTRECODE_WEB_DIST')).pipe(Effect.orDie)
  const directory = Option.isSome(override) ? override.value : yield* path.fromFileUrl(new URL('../../../apps/web/dist', import.meta.url)).pipe(Effect.orDie)
  const text = yield* fs.readFileString(path.join(directory, sourceStamp))

  return Option.some(text.trim()).pipe(Option.filter(commit => /^[0-9a-f]{7,64}$/u.test(commit)))
}).pipe(Effect.orElseSucceed(() => Option.none<string>()))
