import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit, FileSystem, Option, Path } from 'effect'
import { PluginOperationFailed } from '../src/contracts.ts'
import { withRollback } from '../src/pack-engine.ts'

const primary = new PluginOperationFailed({
  message: 'the pack item could not be applied',
  hint: 'Fix the item and run the pack again.',
})

/**
 * A rollback is the last thing that runs, so its failure used to be the easiest thing to lose: the caller saw the
 * failure that started it and nothing said the files were left half-undone.
 */
describe('rollback failures', () => {
  it.live('reports only the failure that started the rollback when the rollback succeeds', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(withRollback(Effect.fail(primary), Effect.void))
      if (!Exit.isFailure(exit)) return assert.fail('the primary failure was reported as a success')
      const failures = exit.cause.reasons.flatMap(reason => (reason._tag === 'Fail' ? [reason.error] : []))
      assert.deepStrictEqual(failures, [primary])
      assert.strictEqual(Option.getOrUndefined(Cause.findErrorOption(exit.cause)), primary)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('attaches a rollback that fails to the error it started from, so neither of them is lost', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const file = path.join(directory, 'config.json')
      yield* fs.writeFileString(file, '{"before":true}\n')
      // A real failure, not a stub: the file this rollback puts back was left read-only, so writing it fails.
      yield* fs.chmod(file, 0o444)
      const rollbackFailure = yield* fs.writeFileString(file, '{"before":true}\n').pipe(Effect.flip)
      yield* fs.chmod(file, 0o644)
      const restored = yield* Effect.exit(withRollback(Effect.fail(primary), Effect.fail(rollbackFailure)))
      if (!Exit.isFailure(restored)) return assert.fail('the primary failure was reported as a success')
      const failures = restored.cause.reasons.flatMap(reason => (reason._tag === 'Fail' ? [reason.error] : []))
      assert.deepStrictEqual(failures, [primary, rollbackFailure])
      // The error the caller reports is still the one that started the rollback: the rollback rides along as its cause.
      assert.strictEqual(Option.getOrUndefined(Cause.findErrorOption(restored.cause)), primary)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
