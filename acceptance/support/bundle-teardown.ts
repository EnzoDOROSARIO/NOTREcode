import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'

/**
 * The acceptance run's one `mao` bundle is removed when the run ends. It is keyed by `MAOCODE_ACCEPTANCE_RUN` (see
 * `vitest.config.ts` and `test/support/installation.ts`), so this run never removes another run's bundle.
 */
export const teardown = async () => {
  const stamp = process.env['MAOCODE_ACCEPTANCE_RUN']
  if (stamp === undefined) return
  await Effect.runPromise(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      yield* fs.remove(path.join(path.resolve(import.meta.dirname, '..', '.runtime', `cli-${stamp}`)), { recursive: true, force: true })
    }).pipe(Effect.provide(NodeServices.layer)),
  )
}
