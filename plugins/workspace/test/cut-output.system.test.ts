import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { initGitRepo, initRepo, services, testGit } from './harness.ts'

/** Longer than the 64 KiB a runner once kept, printed by one cheap read of a one-commit repository. */
const long = 'x'.repeat(70_000)

describe('a jj or git answer past its bound', () => {
  it.live('jj: a long answer is whole, a cut read fails with the way on, and only a caller that asks gets the tail', () =>
    Effect.gen(function* () {
      const { jj, root } = yield* initRepo
      const print = (text: string) => ['log', '--no-graph', '-r', '@', '-T', JSON.stringify(text)]

      assert.strictEqual(yield* jj.text(print(long), { cwd: root }), long)

      // The read that records the working copy first, and the one that skips it.
      for (const ignoreWorkingCopy of [false, true]) {
        const failed = yield* Effect.flip(jj.text(print('0123456789'), { cwd: root, ignoreWorkingCopy, maxOutputBytes: 4 }))
        assert.strictEqual(failed._tag, 'JjCommandFailed')
        assert.include(failed.hint, 'printed more than')
      }
      // A list that also records the working copy is a read to its caller.
      assert.include((yield* Effect.flip(jj.text(['workspace', 'list'], { cwd: root, maxOutputBytes: 4 }))).hint, 'printed more than')
      assert.strictEqual(yield* jj.text(print('0123456789'), { cwd: root, maxOutputBytes: 4, whenCut: 'tail' }), '… (6 bytes dropped)\n6789')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('git: the same, and a commit whose report was cut still succeeds', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const git = yield* testGit
      const { root } = yield* initGitRepo(path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-cut-' }), 'app'))
      const print = (text: string) => ['log', '-1', `--format=tformat:${text}`]

      assert.strictEqual(yield* git.text(print(long), { cwd: root }), long)

      const failed = yield* Effect.flip(git.text(print('0123456789'), { cwd: root, maxOutputBytes: 4 }))
      assert.strictEqual(failed._tag, 'GitCommandFailed')
      assert.include(failed.hint, 'printed more than')
      assert.include(yield* git.text(print('0123456789'), { cwd: root, maxOutputBytes: 4, whenCut: 'tail' }), 'bytes dropped)')

      yield* git.text(['commit', '--allow-empty', '-m', 'a write is not undone by its report'], { cwd: root, maxOutputBytes: 4 })
      assert.strictEqual(yield* git.text(['log', '-1', '--format=%s'], { cwd: root }), 'a write is not undone by its report')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
