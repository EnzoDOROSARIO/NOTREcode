import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { requireMergeable } from '../src/mergeability.ts'
import { answeredPrograms, memoryHistory } from './answered-programs.ts'
import { scratchJjRepo } from './scratch-jj-repo.ts'

describe('mergeability at enqueue', () => {
  it.live(
    'a line that merges onto main@origin passes, and one that conflicts is refused with its files and the rebase command',
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const scratch = yield* scratchJjRepo
        yield* requireMergeable({ spawner, repo: scratch.repo, id: scratch.clean })
        const error = yield* Effect.flip(requireMergeable({ spawner, repo: scratch.repo, id: scratch.conflicting }))
        assert.strictEqual(error._tag, 'LandingWriteFailed')
        assert.include(error.message, scratch.conflicting)
        assert.include(error.message, 'conflicted files: a.txt')
        assert.include(error.hint, '`jj rebase -d main@origin`')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live('a commit the queue repo does not have is refused with the fetch to run, never as a conflict', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const history = yield* memoryHistory({ root: yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-mergeability-' }), origin: false })
      const main = yield* history.commit({ files: { 'a.txt': 'one\n' }, message: 'main' })
      yield* history.push('main', main)
      const spawner = yield* answeredPrograms(history.programs)
      const error = yield* Effect.flip(requireMergeable({ spawner, repo: history.repo, id: 'ff00ff00ff00' }))
      assert.strictEqual(error._tag, 'LandingWriteFailed')
      assert.include(error.message, 'ff00ff00ff00 - not something we can merge')
      assert.notInclude(error.message, 'conflicted files')
      assert.include(error.hint, '`jj git fetch`')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live(
    'a queue repo jj cannot open is refused with the setting to fix',
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const error = yield* Effect.flip(requireMergeable({ spawner, repo: '/', id: 'ff00ff00ff00' }))
        assert.strictEqual(error._tag, 'LandingQueueUnavailable')
        assert.include(error.hint, 'integration-queue.fleet.repo')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )
})
