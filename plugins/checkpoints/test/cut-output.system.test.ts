import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { makeGit } from '../src/git.ts'
import { makeJj } from '../src/jj.ts'
import { initGitRepoAt, initRepoAt, jjEnvironment } from './harness.ts'

/** 700 names of 120 characters: a list longer than the 64 KiB a runner once kept. */
const names = Array.from({ length: 700 }, (_, index) => `${String(index).padStart(4, '0')}-${'n'.repeat(115)}`)

/** Past the 4 MiB a runner reads. */
const largeText = `${'l'.repeat(99)}\n`.repeat(50_000)

describe('checkpoints of a change larger than one runner answer', () => {
  it.live.each([
    { tool: 'git', init: initGitRepoAt, make: makeGit() },
    { tool: 'jj', init: initRepoAt, make: makeJj({ environment: jjEnvironment }) },
  ])('$tool: the diff names every changed file, and a patch past the bound still shows its end', ({ init, make }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-checkpoint-cut-' }), 'app')
      yield* init(root)
      const adapter = yield* make
      const { commitId } = yield* adapter.state(root)

      yield* Effect.forEach(names, name => fs.writeFileString(path.join(root, name), ''), { concurrency: 16, discard: true })
      assert.deepStrictEqual(
        (yield* adapter.diff(root, commitId)).map(change => change.path),
        names,
      )

      yield* fs.writeFileString(path.join(root, 'README.md'), largeText)
      assert.match(yield* adapter.patch(root, commitId), /^… \(\d+ bytes dropped\)\n/u)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
