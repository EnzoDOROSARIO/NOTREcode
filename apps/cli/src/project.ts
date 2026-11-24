import { Config, Effect, Option, Path } from 'effect'

/**
 * The project directory commands act on: `MAOCODE_PROJECT` when set (tests, scripts, a shell alias), else `MAO_PROJECT`
 * (exported into an agent turn's shell, so a nested `mao` acts on the turn's project even from a thread workspace), else
 * the current directory. `Path` has no `cwd`, so the default comes from the process working directory.
 */
export const projectPath = Effect.gen(function* () {
  const path = yield* Path.Path
  const configured = yield* Config.option(Config.String('MAOCODE_PROJECT'))
  const fromTurn = yield* Config.option(Config.String('MAO_PROJECT'))
  return path.resolve(
    Option.getOrElse(
      Option.orElse(configured, () => fromTurn),
      () => globalThis.process.cwd(),
    ),
  )
})
