import { type Kernel } from '@maocode/kernel'
import { titleProcess } from '@maocode/host'
import { type Runtime, type Secrets, TriggersRuntime } from '@maocode/runtime'
import { Effect, Stream } from 'effect'
import { commandTable } from '../command-table.ts'
import { generatedFor } from '../exposed/load.ts'
import { exposedManifest } from '../exposed/manifest.ts'
import { exposedPlan } from '../exposed/plan.ts'
import { longLived } from '../long-lived.ts'
import { type ReplOptions, replLoop } from '../repl-loop.ts'
import { type CliEnvironment, SharedRuntime, type SharedRuntimeShape, withCliRuntime } from '../runtime.ts'
import { Output } from '../output.ts'

/** The REPL's input helpers live with the loop, so the thin REPL and this one parse the same way. */
export { ReplInput, type ReplOptions } from '../repl-loop.ts'

/**
 * `mao repl` in this process: this installation's kernel, runtime and project, with the loop from `repl-loop.ts`. The thin
 * wiring (a connection to the shared server) is `shared-server/thin-repl.ts`; `cli.ts` picks between them.
 */
export const runRepl = (options: ReplOptions) =>
  withCliRuntime(
    ({ kernel, runtime, project }) =>
      Effect.scoped(
        Effect.gen(function* () {
          // `mao` with nothing to run opens this loop: name it, so a process list shows a REPL and not a bare `mao`.
          titleProcess('mao repl')
          const shared: SharedRuntimeShape = { services: { kernel, runtime, project }, context: yield* Effect.context<Kernel | Runtime | Secrets>() }
          const environment = yield* Effect.context<CliEnvironment>()
          // A plugin reloaded while the REPL is open changes the generated commands; `/help` and `mao --help` see it.
          yield* Effect.forkScoped(exposedManifest.follow(kernel))
          // Triggers fire while the REPL is open (`plugins.builtin.triggers.config.supervise`); one supervisor per process.
          if (TriggersRuntime.supervise(runtime.config) && (yield* kernel.operations).some(operation => operation.id === 'triggers.run'))
            yield* Effect.forkScoped(
              kernel.streamEncoded('triggers.run', {}).pipe(
                Stream.runDrain,
                Effect.catchCause(cause => Effect.logDebug('the trigger supervisor stopped; mao triggers run restarts it', cause)),
              ),
            )

          /** `/runs list`, `/ops describe x`…: the table command, run in this REPL's runtime (no second boot, no recovery race). */
          const slashFallback = (words: ReadonlyArray<string>): Effect.Effect<void, never> =>
            Effect.gen(function* () {
              const out = yield* Output
              const [first] = words
              const generated = yield* generatedFor.current
              const entries = [...commandTable, ...exposedPlan.entries(generated.commands)].filter(candidate => candidate.hidden !== true)
              // The longest path the words start with (`/runs list` is not `/runs watch`), else any command of the group.
              const matched = entries
                .filter(candidate => candidate.path.split(' ').every((word, index) => words[index] === word))
                .toSorted((left, right) => right.path.length - left.path.length)[0]
              const entry = matched ?? entries.find(candidate => candidate.path.split(' ')[0] === first)
              if (entry === undefined) return yield* out.status(`unknown command /${words.join(' ')}; /help lists what you can run.`)
              if (entry.repl === false) return yield* out.status(`/${entry.path} cannot run inside the REPL; run \`mao ${entry.path}\` in another shell.`)
              const { runMain } = yield* Effect.promise(() => import('../cli.ts'))
              yield* runMain(words).pipe(Effect.asVoid)
            }).pipe(
              Effect.provideService(SharedRuntime, shared),
              Effect.provide(environment),
              // The loop reports a failing command and goes on: the table command's exit code is not the REPL's.
              Effect.orElseSucceed(() => undefined),
            )

          yield* replLoop({ calls: kernel, home: runtime.config.home, project, options, slashFallback })
        }),
      ),
    longLived,
  )
