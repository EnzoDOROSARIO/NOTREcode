import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Stdio, Stream } from 'effect'
import { runCoded, runProgram } from '../../vitest/run-program.ts'
import { servePrograms } from '../../vitest/serve-programs.ts'

/** What each of the gate's command files exports, for its own `import.meta.main` and for this process. */
interface Command {
  readonly program: Effect.Effect<unknown, unknown, NodeServices.NodeServices>
}

/**
 * The gate's own Node commands for the stubs that run a whole fake gate, in a process that already runs: 36 of a gate's
 * 43 Node starts were these. Each is answered as a fresh start answers (`runProgram`).
 */
export const serveLander = servePrograms(({ file, args, cwd, env }) =>
  Effect.flatMap(
    Effect.promise((): Promise<Command> => import(file)),
    ({ program }) => {
      const start = { args, cwd, env, extendEnv: false }

      // It waits for its hosts, and other parts' calls must not wait for it: it ends by its failure, never by `process.exitCode`.
      return file.endsWith('/rerun-alone.ts') ? runCoded(Effect.as(program, 0), start) : runProgram(program, start)
    },
  ),
)

/** The test that runs the stubs serves them (`stub-parts.ts`); a stub started by hand starts this file, which ends with its stdin. */
const main = Effect.gen(function* () {
  yield* Console.log(String(yield* serveLander))
  yield* (yield* Stdio.Stdio).stdin.pipe(Stream.runDrain)
})

if (import.meta.main) NodeRuntime.runMain(main.pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
