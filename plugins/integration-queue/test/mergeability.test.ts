import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { requireMergeable } from '../src/mergeability.ts'
import { answeredPrograms, memoryHistory } from './answered-programs.ts'

/** A queue repo whose main@origin moved after two lines forked from it: `clean` adds a file, `conflicting` rewrites the line main rewrote. */
const forked = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const history = yield* memoryHistory({ root: yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-mergeability-' }), origin: false })
  const base = yield* history.commit({ files: { 'a.txt': 'one\n' }, message: 'base' })
  const clean = yield* history.commit({ parent: base, files: { 'b.txt': 'clean\n' }, message: 'clean line' })
  const conflicting = yield* history.commit({ parent: base, files: { 'a.txt': 'line\n' }, message: 'conflicting line' })
  yield* history.push('main', yield* history.commit({ parent: base, files: { 'a.txt': 'main\n' }, message: 'main moved' }))

  return { spawner: yield* answeredPrograms(history.programs), repo: history.repo, clean: clean.slice(0, 12), conflicting: conflicting.slice(0, 12) }
})

describe('mergeability at enqueue', () => {
  it.live('a line that merges onto main@origin passes, and one that conflicts is refused with its files and the rebase command', () =>
    Effect.gen(function* () {
      const { spawner, repo, clean, conflicting } = yield* forked
      yield* requireMergeable({ spawner, repo, id: clean })
      const error = yield* Effect.flip(requireMergeable({ spawner, repo, id: conflicting }))
      // A queue on another branch is checked against that branch, never against main: origin has no `trunk` here.
      const elsewhere = yield* Effect.flip(requireMergeable({ spawner, repo, id: clean, base: 'trunk' }))
      assert.include(elsewhere.message, 'against trunk@origin failed')
      assert.strictEqual(error._tag, 'LandingWriteFailed')
      assert.include(error.message, conflicting)
      assert.include(error.message, 'conflicted files: a.txt')
      assert.include(error.hint, '`jj rebase -d main@origin`')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a commit the queue repo does not have is refused with the fetch to run, never as a conflict', () =>
    Effect.gen(function* () {
      const { spawner, repo } = yield* forked
      const error = yield* Effect.flip(requireMergeable({ spawner, repo, id: 'ff00ff00ff00' }))
      assert.strictEqual(error._tag, 'LandingWriteFailed')
      assert.include(error.message, 'ff00ff00ff00 - not something we can merge')
      assert.notInclude(error.message, 'conflicted files')
      assert.include(error.hint, '`jj git fetch`')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a queue repo jj cannot open is refused with the setting to fix', () =>
    Effect.gen(function* () {
      const { spawner } = yield* forked
      const error = yield* Effect.flip(requireMergeable({ spawner, repo: '/', id: 'ff00ff00ff00' }))
      assert.strictEqual(error._tag, 'LandingQueueUnavailable')
      assert.include(error.hint, 'integration-queue.fleet.repo')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
