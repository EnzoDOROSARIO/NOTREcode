import { Effect, Path } from 'effect'
import { recordOutput as recordOutputIn, type RecordedOutput } from '@notrecode/cli-plugin/testing/recording'
// This app's tests boot through the harness itself: importing the boot here registers it exactly as `runCliIn` always
// did. A plugin test reaches the same module by path, so either way one boot serves the run.
import './cli-boot.ts'

/**
 * The CLI test harness: `@notrecode/cli-plugin/testing` holds the contract and the shared helpers, the checkout's
 * `cli-boot.ts` holds the boot, and this module adds what only this app's own tests use (the fixture CLIs and the
 * recording directory under `apps/cli/artifacts`). Keep the surface here re-exported, not re-implemented.
 */
export { runCliIn, runMainIn, startCli } from '@notrecode/cli-plugin/testing'
export type { CliResult, CliRunOptions, CliStream } from '@notrecode/cli-plugin/testing'
export { scratch, withScript } from '@notrecode/cli-plugin/testing/scratch'
export type { Scratch } from '@notrecode/cli-plugin/testing/scratch'

export { fixtureClis, onlyOnPath } from '@notrecode/cli-testing/fixture-clis'

/** `recordOutput`, written beside this app: `apps/cli/artifacts/<name>.txt`, the home of the app's own recordings. */
export const recordOutput = (options: Omit<RecordedOutput, 'directory'>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return yield* recordOutputIn({ ...options, directory: path.resolve(import.meta.dirname, '..', 'artifacts') })
  })
