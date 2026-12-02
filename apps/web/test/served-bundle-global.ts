import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem } from 'effect'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  interface ProvidedContext {
    /** The run's directory for the one `mao` bundle the served web proofs share (`servedBundle` in `served-app.ts`). */
    readonly servedBundleRun: string
  }
}

/**
 * Gives the system run one empty directory, outside the checkout, for the served web proofs' shared `mao` bundle, and
 * removes it when the run ends. The build itself stays lazy: the first file that needs the bundle builds it, so a run
 * with no served proof pays nothing.
 */
export const setup = async (project: TestProject) => {
  const run = await Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      return yield* fs.makeTempDirectory({ prefix: 'maocode-served-bundle-' })
    }).pipe(Effect.provide(NodeServices.layer)),
  )
  project.provide('servedBundleRun', run)
  return () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.remove(run, { recursive: true, force: true })
      }).pipe(Effect.provide(NodeServices.layer)),
    )
}
