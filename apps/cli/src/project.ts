import { Config, Effect, Option, Path } from 'effect'

/**
 * The project directory commands act on: `MAOCODE_PROJECT` when set (tests, scripts, a shell alias), else the
 * current directory. `Path` has no `cwd`, so the default comes from the process working directory.
 */
export const projectPath = Effect.gen(function* () {
  const path = yield* Path.Path
  const configured = yield* Config.option(Config.String('MAOCODE_PROJECT'))
  return path.resolve(Option.getOrElse(configured, () => globalThis.process.cwd()))
})
