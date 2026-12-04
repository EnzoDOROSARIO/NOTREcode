import { assert, describe, it } from '@effect/vitest'
import { threadsList } from '@maocode/threads/contracts'
import { Effect, Exit, FileSystem } from 'effect'
import { workspacesStartDefault, workspacesStartOptions, workspacesStartThread } from '../src/contracts.ts'
import { autoWorkspaceKernel, initGitRepo, initRepo, services } from './harness.ts'

describe.concurrent('new-thread start options', () => {
  it.live(
    'a jj project offers its bookmarks, defaults to the folder and remembers a new workspace',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        yield* jj.text(['bookmark', 'create', 'feature', '-r', '@-'], { cwd: root })
        const kernel = yield* autoWorkspaceKernel()
        const first = yield* kernel.invoke(workspacesStartOptions, { project: root })
        assert.strictEqual(first.vcs, 'jj')
        assert.strictEqual(first.mode, 'folder')
        assert.strictEqual(first.base, 'main')
        assert.deepStrictEqual([...first.bases].sort(), ['feature', 'main'])
        assert.strictEqual(first.bases[0], 'main', 'the default base leads the list')
        yield* kernel.invoke(workspacesStartDefault, { project: root, mode: 'workspace', base: 'feature' })
        const remembered = yield* kernel.invoke(workspacesStartOptions, { project: root })
        assert.strictEqual(remembered.mode, 'workspace')
        assert.strictEqual(remembered.base, 'feature')
        assert.strictEqual(remembered.bases[0], 'feature')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'a git project lists its branches; a plain folder can only run in place',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const gitRoot = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-start-git-' })
        yield* initGitRepo(gitRoot)
        const plain = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-start-plain-' })
        const kernel = yield* autoWorkspaceKernel()
        const git = yield* kernel.invoke(workspacesStartOptions, { project: gitRoot })
        assert.strictEqual(git.vcs, 'git')
        assert.deepStrictEqual(git.bases, ['main'])
        const folder = yield* kernel.invoke(workspacesStartOptions, { project: plain })
        assert.deepStrictEqual({ vcs: folder.vcs, bases: folder.bases, mode: folder.mode }, { vcs: null, bases: [], mode: 'folder' })
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'starts a thread in a fresh workspace of the project, from the picked base',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        yield* jj.text(['bookmark', 'create', 'feature', '-r', '@-'], { cwd: root })
        const fs = yield* FileSystem.FileSystem
        const kernel = yield* autoWorkspaceKernel()
        const started = yield* kernel.invoke(workspacesStartThread, { title: 'Fix the login', project: root, base: 'feature' })
        assert.strictEqual(started.thread.project, root)
        assert.strictEqual(started.workspace.thread, started.thread.id)
        assert.strictEqual(started.workspace.base, 'feature')
        assert.notStrictEqual(started.workspace.path, root)
        assert.isTrue(yield* fs.exists(`${started.workspace.path}/README.md`), 'the workspace is a checkout of the project')
        // A git thread branch is the thread's own, never a base the next thread is offered.
        const gitRoot = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-start-git-' })
        yield* initGitRepo(gitRoot)
        yield* Effect.addFinalizer(() => fs.remove(`${gitRoot}-threads`, { recursive: true, force: true }).pipe(Effect.ignore))
        yield* kernel.invoke(workspacesStartThread, { title: 'In git', project: gitRoot })
        assert.deepStrictEqual((yield* kernel.invoke(workspacesStartOptions, { project: gitRoot })).bases, ['main'])
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'a folder no workspace can come from archives the thread it created and says why',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const plain = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-start-plain-' })
        const kernel = yield* autoWorkspaceKernel()
        const exit = yield* Effect.exit(kernel.invoke(workspacesStartThread, { title: 'Nowhere', project: plain }))
        assert.isTrue(Exit.isFailure(exit))
        const open = yield* kernel.invoke(threadsList, { project: plain })
        assert.deepStrictEqual(open.threads, [], 'no open thread claims to be isolated')
        const all = yield* kernel.invoke(threadsList, { project: plain, includeArchived: true })
        assert.strictEqual(all.threads.length, 1)
      }).pipe(Effect.provide(services)),
    30_000,
  )
})
