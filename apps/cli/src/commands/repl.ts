import { type Kernel } from '@maocode/kernel'
import { titleProcess } from '@maocode/host'
import { type Runtime, runtimePaths, type Secrets, TriggersRuntime } from '@maocode/runtime'
import { Deferred, Effect, Exit, Fiber, Stream } from 'effect'
import { commandTable } from '../command-table.ts'
import { generatedFor } from '../exposed/load.ts'
import { exposedManifest } from '../exposed/manifest.ts'
import { exposedPlan } from '../exposed/plan.ts'
import { longLived } from '../long-lived.ts'
import { Output } from '../output.ts'
import { projectPath } from '../project.ts'
import { type ReplOptions, replLoop } from '../repl-loop.ts'
import type { CliFailure } from '../errors.ts'
import { type CliRequirements, SharedRuntime, type SharedRuntimeShape, withCliRuntime } from '../runtime.ts'
import { pendingCalls, type ReplCalls } from '../turn.ts'

/** The REPL's input helpers live with the loop, so the thin REPL and this one parse the same way. */
export { ReplInput, type ReplOptions } from '../repl-loop.ts'

/**
 * `mao repl` in this process: this installation's kernel, runtime and project, with the loop from `repl-loop.ts`. The thin
 * wiring (a connection to the shared server) is `shared-server/thin-repl.ts`; `cli.ts` picks between them.
 *
 * The loop starts *before* the boot and runs on `pendingCalls`: a prompt drawn first is a terminal that answers at once,
 * and the boot finishes behind it (the runtime lives as long as the loop, which is what `leaving` says). A boot that
 * fails is this command's failure, so the reason is printed instead of a prompt no keystroke can use.
 */
export const runRepl = (options: ReplOptions) =>
  Effect.scoped(
    Effect.gen(function* () {
      // Both are read without a boot: the loop draws its banner and its prompt before the runtime exists.
      const project = yield* projectPath
      const home = yield* Effect.map(runtimePaths({ project }), paths => paths.home)
      // Only what a table command needs: the kernel, runtime and secrets arrive with the boot, not from here.
      const environment = yield* Effect.context<CliRequirements>()
      const booted = yield* Deferred.make<ReplCalls, CliFailure>()
      const shared = yield* Deferred.make<SharedRuntimeShape, CliFailure>()
      const leaving = yield* Deferred.make<void>()

      /** `/runs list`, `/ops describe x`…: the table command, run in this REPL's runtime (no second boot, no recovery race). */
      const slashFallback = (words: ReadonlyArray<string>): Effect.Effect<void, never, CliRequirements> =>
        Effect.gen(function* () {
          const out = yield* Output
          const bootedRuntime = yield* Deferred.await(shared)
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
          yield* runMain(words).pipe(Effect.asVoid, Effect.provideService(SharedRuntime, bootedRuntime))
        }).pipe(
          Effect.provide(environment),
          // The loop reports a failing command and goes on: the table command's exit code is not the REPL's.
          Effect.orElseSucceed(() => undefined),
        )

      const boot = withCliRuntime(
        ({ kernel, runtime, project: bootedProject }) =>
          Effect.scoped(
            Effect.gen(function* () {
              // `mao` with nothing to run opens this loop: name it, so a process list shows a REPL and not a bare `mao`.
              titleProcess('mao repl')
              const context = yield* Effect.context<Kernel | Runtime | Secrets>()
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
              const services = { kernel, runtime, project: bootedProject }
              yield* Deferred.succeed(booted, kernel)
              yield* Deferred.succeed(shared, { services, context })
              // The runtime outlives the prompt and lives exactly as long as the loop that reads it.
              yield* Deferred.await(leaving)
            }),
          ),
        longLived,
      )
      const booting = yield* Effect.forkScoped(boot)
      const loop = replLoop({ calls: pendingCalls(booted), home, project, options, slashFallback }).pipe(
        Effect.ensuring(Effect.asVoid(Deferred.succeed(leaving, undefined))),
      )
      yield* Effect.raceFirst(
        loop,
        Effect.flatMap(Fiber.await(booting), exit => (Exit.isFailure(exit) ? Effect.failCause(exit.cause) : Effect.never)),
      )
    }),
  )
