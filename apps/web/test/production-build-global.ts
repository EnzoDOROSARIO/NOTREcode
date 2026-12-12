import { Cause, Effect, Exit, Scope } from 'effect'
import type { TestProject } from 'vitest/node'
import type { BuiltFile } from '../src/build.ts'

declare module 'vitest' {
  interface ProvidedContext {
    /** The channel a test worker asks this run's one production build of the web UI on (`production-build.ts`). */
    readonly productionBuildChannel: string
  }
}

/** What a worker asks, and what the main process answers to every worker listening, on the build channel. */
export type ProductionBuildMessage =
  | { readonly _tag: 'Wanted' }
  | { readonly _tag: 'Built'; readonly files: ReadonlyArray<BuiltFile> }
  | { readonly _tag: 'Failed'; readonly message: string }

/**
 * Builds the web UI once per run, in this, the main process, for every worker that asks (`production-build.ts`). Worker
 * threads share nothing else, so each one built its own: five of them building at once under the six-worker unit run
 * timed the budget check out on main 72401703. The build stays lazy: a run where no file asks loads neither Vite's build
 * nor the app's config.
 */
export const setup = (project: TestProject) => {
  const name = `notrecode-web-build-${process.pid}`
  const channel = new BroadcastChannel(name)
  const scope = Effect.runSync(Scope.make())
  const answer = Effect.runSync(
    Effect.cached(
      Effect.promise(() => import('../src/build.ts')).pipe(
        Effect.flatMap(module => module.buildWeb({ write: false })),
        Effect.map((files): ProductionBuildMessage => ({ _tag: 'Built', files })),
        Effect.catchCause(cause => Effect.succeed<ProductionBuildMessage>({ _tag: 'Failed', message: Cause.pretty(cause) })),
      ),
    ),
  )
  channel.onmessage = (event: MessageEvent<ProductionBuildMessage>) => {
    if (event.data._tag !== 'Wanted') return
    Effect.runFork(
      Effect.forkIn(
        Effect.flatMap(answer, message => Effect.sync(() => channel.postMessage(message))),
        scope,
      ),
    )
  }
  project.provide('productionBuildChannel', name)
  return () => Effect.runPromise(Scope.close(scope, Exit.void)).finally(() => channel.close())
}
