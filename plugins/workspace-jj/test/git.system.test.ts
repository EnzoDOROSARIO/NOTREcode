import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Path } from 'effect'
import {
  workspacesCreate,
  workspacesDiff,
  workspacesIntegrate,
  workspacesProject,
  workspacesRemove,
  workspacesSnapshot,
  workspacesStatus,
} from '../src/contracts.ts'
import { asThread, initGitRepo, services, testGit, workspaceKernel } from './harness.ts'

describe('git thread workspaces', () => {
  it.live(
    'a git repository without JJ gets a git worktree on the thread branch; snapshot, diff, integrate and remove',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const git = yield* testGit
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-git-' })
        const repo = yield* initGitRepo(path.join(root, 'app'))
        const kernel = yield* workspaceKernel()

        const resolved = yield* kernel.invoke(workspacesProject, { project: repo.root })
        assert.strictEqual(resolved.kind, 'single')
        assert.strictEqual(resolved.repos[0]?.vcs, 'git')

        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'g1', project: repo.root }).pipe(withInvocation(asThread('g1')))
        assert.strictEqual(workspace.vcs, 'git')
        assert.strictEqual(workspace.path, path.join(root, 'app-threads', 'thread-g1'))
        assert.isTrue(yield* fs.exists(path.join(workspace.path, 'README.md')))
        assert.strictEqual(yield* git.text(['symbolic-ref', '--short', 'HEAD'], { cwd: workspace.path }), 'thread-g1')

        yield* fs.writeFileString(path.join(workspace.path, 'feature.txt'), 'git work\n')
        assert.deepStrictEqual(yield* kernel.invoke(workspaceRoot, {}).pipe(withInvocation(asThread('g1'))), { root: workspace.path })

        const status = yield* kernel.invoke(workspacesStatus, { thread: 'g1' })
        assert.include(status.status, 'thread-g1')
        // An untracked file counts as added, as git status shows it.
        assert.deepStrictEqual(status.files, [{ path: 'feature.txt', status: 'added', additions: null, deletions: null }])
        assert.deepStrictEqual(status.repos, [])

        const diff = yield* kernel.invoke(workspacesDiff, { thread: 'g1' })
        assert.include(diff.patch, 'git work')
        assert.isFalse(diff.truncated)

        const snapshot = yield* kernel.invoke(workspacesSnapshot, { thread: 'g1', message: 'feat: git feature' })
        assert.isNotEmpty(snapshot.changeId)
        assert.strictEqual(yield* git.text(['log', '-1', '--format=%s'], { cwd: workspace.path }), 'feat: git feature')

        const rebaseOnly = yield* kernel.invoke(workspacesIntegrate, { thread: 'g1', land: false })
        assert.isFalse(rebaseOnly.baseAdvanced)
        assert.isFalse(rebaseOnly.upToDate)
        assert.strictEqual(yield* git.text(['log', '-1', '--format=%s'], { cwd: repo.root }), 'base')

        const integrated = yield* kernel.invoke(workspacesIntegrate, { thread: 'g1' })
        assert.isTrue(integrated.baseAdvanced)
        assert.isFalse(integrated.upToDate)
        assert.deepStrictEqual(integrated.repos, [])
        // main in the project checkout is the commit the thread made: the base branch moved, nothing was pushed.
        assert.strictEqual(yield* git.text(['log', '-1', '--format=%s'], { cwd: repo.root }), 'feat: git feature')

        const again = yield* kernel.invoke(workspacesIntegrate, { thread: 'g1' })
        assert.isTrue(again.upToDate)

        yield* kernel.invoke(workspacesRemove, { thread: 'g1', confirm: true })
        assert.isFalse(yield* fs.exists(workspace.path))
        assert.notInclude(yield* git.text(['worktree', 'list'], { cwd: repo.root }), 'thread-g1')
        assert.notInclude(yield* git.text(['branch', '--list', 'thread-g1'], { cwd: repo.root }), 'thread-g1')
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'a git superproject branches its submodules in one workspace: a turn edits both, the superproject lands both',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const git = yield* testGit
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-submodule-' })
        const lib = yield* initGitRepo(path.join(root, 'lib'))
        const superproject = yield* initGitRepo(path.join(root, 'super'))
        yield* git.text(['-c', 'protocol.file.allow=always', 'submodule', 'add', '--', lib.root, 'vendor/lib'], { cwd: superproject.root })
        yield* git.text(['-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', 'add submodule'], { cwd: superproject.root })
        const kernel = yield* workspaceKernel()

        const resolved = yield* kernel.invoke(workspacesProject, { project: superproject.root })
        assert.strictEqual(resolved.source, 'submodules')
        assert.deepStrictEqual(
          resolved.repos.map(repo => [repo.name, repo.role]),
          [
            ['super', 'member'],
            ['vendor-lib', 'submodule'],
          ],
        )

        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 's1', project: superproject.root })
        assert.strictEqual(workspace.vcs, 'multi')
        const superRepo = workspace.repos.find(repo => repo.name === 'super')
        const libRepo = workspace.repos.find(repo => repo.name === 'vendor-lib')
        assert.isDefined(superRepo)
        assert.isDefined(libRepo)
        if (superRepo === undefined || libRepo === undefined) return
        assert.strictEqual(libRepo.path, path.join(superRepo.path, 'vendor', 'lib'))
        assert.isTrue(yield* fs.exists(path.join(libRepo.path, 'README.md')), 'the submodule is checked out in the superproject worktree')
        assert.strictEqual(yield* git.text(['symbolic-ref', '--short', 'HEAD'], { cwd: libRepo.path }), 'thread-s1')

        // One turn edits the superproject and its submodule.
        yield* fs.writeFileString(path.join(superRepo.path, 'app.txt'), 'super work\n')
        yield* fs.writeFileString(path.join(libRepo.path, 'lib.txt'), 'submodule work\n')

        const diff = yield* kernel.invoke(workspacesDiff, { thread: 's1' })
        assert.include(diff.repos.find(repo => repo.name === 'super')?.patch ?? '', 'super work')
        assert.include(diff.repos.find(repo => repo.name === 'vendor-lib')?.patch ?? '', 'submodule work')

        yield* kernel.invoke(workspacesSnapshot, { thread: 's1', message: 'feat: super and submodule' })
        // The submodule is committed first, so the superproject's gitlink records the new commit.
        assert.strictEqual(yield* git.text(['log', '-1', '--format=%s'], { cwd: libRepo.path }), 'feat: super and submodule')
        assert.strictEqual(yield* git.text(['log', '-1', '--format=%s'], { cwd: superRepo.path }), 'feat: super and submodule')
        const recorded = yield* git.text(['ls-tree', 'HEAD', '--', 'vendor/lib'], { cwd: superRepo.path })
        assert.strictEqual(recorded.split(/\s+/u)[2], yield* git.text(['rev-parse', 'HEAD'], { cwd: libRepo.path }))

        const integrated = yield* kernel.invoke(workspacesIntegrate, { thread: 's1' })
        const superIntegration = integrated.repos.find(repo => repo.name === 'super')
        const libIntegration = integrated.repos.find(repo => repo.name === 'vendor-lib')
        assert.isTrue(superIntegration?.baseAdvanced)
        assert.isTrue(libIntegration?.upToDate, 'a submodule lands through its superproject')
        assert.strictEqual(yield* git.text(['log', '-1', '--format=%s'], { cwd: superproject.root }), 'feat: super and submodule')

        yield* kernel.invoke(workspacesRemove, { thread: 's1', confirm: true })
        assert.isFalse(yield* fs.exists(workspace.path))
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'a git worktree snapshot and integrate stamp the same trailer once, and integrate stamps an older description',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const git = yield* testGit
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-git-trailer-' })
        const repo = yield* initGitRepo(path.join(root, 'app'))
        const kernel = yield* workspaceKernel()
        const trailers = [{ key: 'Notrecode-Thread', value: 'notre://k/thread/t' }]
        const count = (message: string) => message.split('\n').filter(line => line === 'Notrecode-Thread: notre://k/thread/t').length
        const messageOf = (cwd: string) => git.text(['log', '-1', '--format=%B'], { cwd })

        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'g1', project: repo.root })
        yield* fs.writeFileString(path.join(workspace.path, 'feature.txt'), 'git work\n')
        yield* kernel.invoke(workspacesSnapshot, { thread: 'g1', message: 'feat: git feature', trailers })
        assert.strictEqual(count(yield* messageOf(workspace.path)), 1)

        const rebasedOnly = yield* kernel.invoke(workspacesIntegrate, { thread: 'g1', land: false, trailers })
        assert.isFalse(rebasedOnly.baseAdvanced)
        assert.strictEqual(count(yield* messageOf(workspace.path)), 1)
        const integrated = yield* kernel.invoke(workspacesIntegrate, { thread: 'g1', trailers })
        assert.isTrue(integrated.baseAdvanced)
        assert.strictEqual(count(yield* messageOf(repo.root)), 1)
        const again = yield* kernel.invoke(workspacesIntegrate, { thread: 'g1', trailers })
        assert.isTrue(again.upToDate)
        assert.strictEqual(count(yield* messageOf(repo.root)), 1)

        // A snapshot made without trailers is stamped on integrate, and a second integrate does not duplicate the line.
        yield* fs.writeFileString(path.join(workspace.path, 'feature.txt'), 'git work again\n')
        yield* kernel.invoke(workspacesSnapshot, { thread: 'g1', message: 'feat: no trailer' })
        const stamped = yield* kernel.invoke(workspacesIntegrate, { thread: 'g1', land: false, trailers })
        assert.isFalse(stamped.baseAdvanced)
        assert.strictEqual(yield* messageOf(workspace.path), 'feat: no trailer\n\nNotrecode-Thread: notre://k/thread/t')
        assert.strictEqual(yield* git.text(['log', '-1', '--format=%an'], { cwd: workspace.path }), 'Notrecode Test')
        const stampedTwice = yield* kernel.invoke(workspacesIntegrate, { thread: 'g1', land: false, trailers })
        assert.isFalse(stampedTwice.baseAdvanced)
        assert.strictEqual(count(yield* messageOf(workspace.path)), 1)
        const landed = yield* kernel.invoke(workspacesIntegrate, { thread: 'g1', trailers })
        assert.isTrue(landed.baseAdvanced)
        assert.strictEqual(count(yield* messageOf(repo.root)), 1)
        assert.strictEqual(yield* git.text(['log', '-1', '--format=%an'], { cwd: repo.root }), 'Notrecode Test')
      }).pipe(Effect.provide(services)),
    60_000,
  )
})
