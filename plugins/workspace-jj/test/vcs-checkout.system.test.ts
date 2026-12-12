import { assert, describe, it } from '@effect/vitest'
import { threadsCreate } from '@notrecode/threads/contracts'
import { projectsAdd } from '@notrecode/threads/projects'
import { Effect, Exit, FileSystem, Path } from 'effect'
import { vcsLog } from '../src/vcs-contracts.ts'
import { initGitRepo, initRepo, services, testGit, vcsGraphKernel, workspaceKernel } from './harness.ts'

/**
 * Owner round 13: the VCS graph detects whether a folder is a git or jj repository, and whether it is the repository's
 * own folder, a jj workspace or a git worktree. A server started without `--project` reads each thread's own folder.
 * Every repository is made by the installed `git` and `jj` in a temporary folder.
 */
describe.concurrent('vcs checkout', () => {
  it.live(
    'git: the repository folder is the root, a linked worktree names itself and its repository',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const git = yield* testGit
        const parent = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vcs-git-' })
        const { root } = yield* initGitRepo(path.join(parent, 'repo'))
        const tree = path.join(parent, 'side-tree')
        yield* git.text(['worktree', 'add', '-b', 'side', tree], { cwd: root })
        const kernel = yield* workspaceKernel()
        const repository = yield* fs.realPath(root)

        const main = yield* kernel.invoke(vcsLog, { root, limit: 5 })
        assert.deepStrictEqual(main.checkout, { kind: 'root', name: 'repo', repository })

        const linked = yield* kernel.invoke(vcsLog, { root: tree, limit: 5 })
        assert.strictEqual(linked.root, yield* fs.realPath(tree))
        assert.deepStrictEqual(linked.checkout, { kind: 'worktree', name: 'side-tree', repository })
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'jj: the repository folder is the default workspace at the root, a second workspace names itself and its repository',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { root, jj } = yield* initRepo
        const second = `${root}-second`
        yield* Effect.addFinalizer(() => fs.remove(second, { recursive: true, force: true }).pipe(Effect.ignore))
        yield* jj.text(['workspace', 'add', '--name', 'second', second], { cwd: root })
        const kernel = yield* workspaceKernel()
        const repository = yield* fs.realPath(root)

        const main = yield* kernel.invoke(vcsLog, { root, limit: 5 })
        assert.deepStrictEqual(main.checkout, { kind: 'root', name: 'default', repository })

        const other = yield* kernel.invoke(vcsLog, { root: second, limit: 5 })
        assert.strictEqual(other.vcs, 'jj')
        assert.deepStrictEqual(other.checkout, { kind: 'workspace', name: 'second', repository })
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'without a project: a thread reads the repository of the folder it was started in, and a folder with none says what to run',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const parent = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vcs-thread-' })
        const { root } = yield* initGitRepo(path.join(parent, 'repo'))
        const plain = path.join(parent, 'plain')
        yield* fs.makeDirectory(plain)
        const kernel = yield* vcsGraphKernel

        const thread = yield* kernel.invoke(threadsCreate, { title: 'in a git folder', project: root })
        const log = yield* kernel.invoke(vcsLog, { thread: thread.id, limit: 5 })
        assert.strictEqual(log.vcs, 'git')
        assert.strictEqual(log.root, yield* fs.realPath(root))
        assert.strictEqual(log.checkout.kind, 'root')
        assert.strictEqual(log.revisions[0]?.description, 'base')

        const elsewhere = yield* kernel.invoke(threadsCreate, { title: 'in a plain folder', project: plain })
        const refused = yield* kernel.invoke(vcsLog, { thread: elsewhere.id }).pipe(Effect.exit)
        assert.isTrue(Exit.isFailure(refused))
        if (Exit.isFailure(refused)) assert.include(JSON.stringify(refused.cause), 'git init')

        const noFolder = yield* kernel.invoke(threadsCreate, { title: 'no folder' })
        const nothing = yield* kernel.invoke(vcsLog, { thread: noFolder.id }).pipe(Effect.exit)
        assert.isTrue(Exit.isFailure(nothing))
        if (Exit.isFailure(nothing)) assert.include(JSON.stringify(nothing.cause), 'Start a thread in a project folder')

        // No thread at all (the rail's panel): the project folder used last.
        yield* kernel.invoke(projectsAdd, { path: root })
        const recent = yield* kernel.invoke(vcsLog, { limit: 5 })
        assert.strictEqual(recent.root, yield* fs.realPath(root))
      }).pipe(Effect.provide(services)),
    30_000,
  )
})
