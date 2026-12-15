import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit, FileSystem, Path } from 'effect'
import { vcsFile, vcsPaths } from '../src/vcs-contracts.ts'
import { initGitRepo, initRepo, services, workspaceKernel } from './harness.ts'

/**
 * Owner, 2026-12-15: a file an answer names opens the version the answer was written against (GitHub's permalink), not
 * whatever the workspace holds now. `vcs.file` reads one file at a revision and `vcs.paths` says which of a message's
 * paths were files there, against repositories the installed `jj` and `git` make in a temporary folder.
 */
describe('a file at a revision', () => {
  it.live(
    'jj: reads the file as the change held it, lists which paths were files, and falls back to the commit once the change is gone',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root, jj } = yield* initRepo
        const kernel = yield* workspaceKernel()
        yield* fs.makeDirectory(path.join(root, 'src'))
        yield* fs.writeFileString(path.join(root, 'src', 'a.ts'), 'export const a = 1\n')
        yield* jj.text(['describe', '-m', 'first'], { cwd: root })
        const [changeId = '', commitId = ''] = (yield* jj.text(['log', '--no-graph', '-r', '@', '-T', 'change_id ++ " " ++ commit_id'], { cwd: root })).split(
          ' ',
        )
        yield* jj.text(['new', '-m', 'second'], { cwd: root })
        yield* fs.writeFileString(path.join(root, 'src', 'a.ts'), 'export const a = 2\n')
        yield* fs.writeFileString(path.join(root, 'later.ts'), 'later\n')

        const read = yield* kernel.invoke(vcsFile, { root, revision: changeId, path: 'src/a.ts' })
        assert.strictEqual(read.text, 'export const a = 1\n')
        assert.deepStrictEqual([read.changeId, read.commitId, read.binary, read.truncated], [changeId, commitId, false, false])

        const paths = yield* kernel.invoke(vcsPaths, { root, revision: changeId, paths: ['later.ts', 'src/a.ts', 'src', 'README.md'] })
        assert.deepStrictEqual(paths.present, ['src/a.ts', 'README.md'])

        const missing = yield* kernel.invoke(vcsFile, { root, revision: changeId, path: 'later.ts' }).pipe(Effect.exit)
        assert.isTrue(Exit.isFailure(missing))
        assert.include(JSON.stringify(missing), 'VcsPathNotFound')
        const folder = yield* kernel.invoke(vcsFile, { root, revision: changeId, path: 'src' }).pipe(Effect.exit)
        assert.include(JSON.stringify(folder), 'VcsPathNotFound')

        // The change abandoned: its id names nothing, its commit still reads.
        yield* jj.text(['abandon', changeId], { cwd: root })
        const gone = yield* kernel.invoke(vcsFile, { root, revision: changeId, path: 'src/a.ts' }).pipe(Effect.exit)
        assert.include(JSON.stringify(gone), 'VcsRevisionNotFound')
        const fallen = yield* kernel.invoke(vcsFile, { root, revision: changeId, fallback: commitId, path: 'src/a.ts' })
        assert.strictEqual(fallen.text, 'export const a = 1\n')
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'git: reads the file at a commit and lists which paths were files there',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vcs-file-' })
        const { root, git } = yield* initGitRepo(path.join(scratch, 'repo'))
        const kernel = yield* workspaceKernel()
        yield* fs.writeFileString(path.join(root, 'big.txt'), 'x'.repeat(1024 * 1024 + 10))
        yield* git.text(['add', '-A'], { cwd: root })
        yield* git.text(['-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', 'big'], { cwd: root })
        const commitId = yield* git.text(['rev-parse', 'HEAD'], { cwd: root })
        yield* fs.writeFileString(path.join(root, 'README.md'), 'changed\n')

        const read = yield* kernel.invoke(vcsFile, { root, revision: commitId, path: 'README.md' })
        assert.strictEqual(read.text, 'repo base\n')
        assert.strictEqual(read.changeId, commitId)
        const paths = yield* kernel.invoke(vcsPaths, { root, revision: commitId, paths: ['nope.md', 'README.md'] })
        assert.deepStrictEqual(paths.present, ['README.md'])
        const big = yield* kernel.invoke(vcsFile, { root, revision: commitId, path: 'big.txt' })
        assert.deepStrictEqual([big.truncated, big.text], [true, ''], 'a file over the bound is said to be cut, never shown from its tail')
      }).pipe(Effect.provide(services)),
    60_000,
  )
})
