import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Path } from 'effect'
import {
  workspacesCreate,
  workspacesDiff,
  workspacesGet,
  workspacesIntegrate,
  workspacesProject,
  workspacesRemove,
  workspacesRevision,
  workspacesSnapshot,
  workspacesStatus,
} from '../src/contracts.ts'
import { asThread, initGitRepo, initRepoAt, services, testGit, workspaceKernel } from './harness.ts'

const projectNames = (project: { readonly repos: ReadonlyArray<{ readonly name: string }> }) => project.repos.map(repo => repo.name)

/**
 * Two jj repositories and one plain git repository in one folder: the multi-repo project the plugin branches into a single
 * thread workspace, with one sort of worktree per ecosystem.
 */
const folderProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-multirepo-' })
  const project = path.join(root, 'workspace')
  yield* fs.makeDirectory(project, { recursive: true })
  const api = yield* initRepoAt(path.join(project, 'api'))
  const web = yield* initRepoAt(path.join(project, 'web'))
  const cli = yield* initGitRepo(path.join(project, 'cli'))

  return { root, project, api, web, cli }
})

describe('multi-repo thread workspaces', () => {
  it.live(
    'one workspace branches every repository: a turn edits two, diff and integrate cover all of them',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root, project, api, web, cli } = yield* folderProject
        const kernel = yield* workspaceKernel()

        const resolved = yield* kernel.invoke(workspacesProject, { project })
        assert.strictEqual(resolved.kind, 'multi')
        assert.strictEqual(resolved.source, 'folder')
        assert.deepStrictEqual(projectNames(resolved), ['api', 'cli', 'web'])
        assert.deepStrictEqual(
          resolved.repos.map(repo => repo.vcs),
          ['jj', 'git', 'jj'],
        )

        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 't1', project }).pipe(withInvocation(asThread('t1')))
        assert.strictEqual(workspace.vcs, 'multi')
        assert.strictEqual(workspace.base, 'main')
        assert.strictEqual(workspace.path, path.join(root, 'workspace-threads', 'thread-t1'))
        assert.deepStrictEqual(
          workspace.repos.map(repo => [repo.name, repo.vcs, repo.path]),
          [
            ['api', 'jj', path.join(workspace.path, 'api')],
            ['cli', 'git', path.join(workspace.path, 'cli')],
            ['web', 'jj', path.join(workspace.path, 'web')],
          ],
        )
        for (const repo of workspace.repos) assert.isTrue(yield* fs.exists(repo.path), `${repo.name} has a worktree`)

        // One turn edits two repositories, and every path is resolved against the one workspace root.
        yield* fs.writeFileString(path.join(workspace.path, 'api', 'greeting.txt'), 'hello from api\n')
        yield* fs.writeFileString(path.join(workspace.path, 'web', 'page.txt'), 'hello from web\n')
        yield* fs.writeFileString(path.join(workspace.path, 'cli', 'flag.txt'), 'hello from cli\n')
        assert.deepStrictEqual(yield* kernel.invoke(workspaceRoot, {}).pipe(withInvocation(asThread('t1'))), { root: workspace.path })

        const status = yield* kernel.invoke(workspacesStatus, { thread: 't1' })
        assert.lengthOf(status.repos, 3)
        const byName = new Map(status.repos.map(repo => [repo.name, repo]))
        assert.match(byName.get('api')?.status ?? '', /Working copy/u)
        assert.match(byName.get('cli')?.status ?? '', /thread-t1/u)

        const diff = yield* kernel.invoke(workspacesDiff, { thread: 't1' })
        assert.lengthOf(diff.repos, 3)
        assert.isFalse(diff.truncated)
        const patchOf = (name: string) => diff.repos.find(repo => repo.name === name)?.patch ?? ''
        assert.include(patchOf('api'), 'hello from api')
        assert.include(patchOf('web'), 'hello from web')
        assert.include(patchOf('cli'), 'hello from cli')
        assert.include(diff.patch, '# api')
        assert.include(diff.patch, '# web')

        const revision = yield* kernel.invoke(workspacesRevision, { thread: 't1' })
        assert.lengthOf(revision.repos, 3)
        for (const repo of revision.repos) assert.isNotEmpty(repo.changeId)

        const snapshot = yield* kernel.invoke(workspacesSnapshot, { thread: 't1', message: 'feat: touch three repos' })
        assert.deepStrictEqual(
          snapshot.repos.map(repo => repo.name),
          ['api', 'cli', 'web'],
        )
        for (const repo of snapshot.repos) assert.isNotEmpty(repo.changeId)

        const gitStatusBefore = yield* (yield* testGit).text(['status', '--porcelain'], { cwd: cli.root })
        assert.strictEqual(gitStatusBefore, '', `the cli project checkout is clean before integrate: ${gitStatusBefore}`)

        const integrated = yield* kernel.invoke(workspacesIntegrate, { thread: 't1' })
        assert.lengthOf(integrated.repos, 3)
        assert.isTrue(
          integrated.baseAdvanced,
          JSON.stringify(
            integrated.repos.map(repo => ({
              name: repo.name,
              upToDate: repo.upToDate,
              baseAdvanced: repo.baseAdvanced,
              note: repo.note,
              revisions: repo.revisions.length,
            })),
          ),
        )
        assert.isFalse(integrated.upToDate)
        assert.deepStrictEqual(integrated.conflicts, [])
        assert.deepStrictEqual(Object.keys(integrated.baseCommits).sort(), ['api', 'cli', 'web'])
        assert.isFalse(integrated.baseMoved)
        for (const repo of integrated.repos) assert.isTrue(repo.baseAdvanced, `${repo.name} advanced`)
        assert.deepStrictEqual(
          integrated.repos.map(repo => repo.name),
          ['api', 'cli', 'web'],
        )

        // Every base moved: each jj bookmark points at the repository's newest revision, the git branch at the commit.
        assert.strictEqual(yield* api.jj.changeId('main', { cwd: api.root }), integrated.repos.find(repo => repo.name === 'api')?.revisions.at(0)?.changeId)
        assert.strictEqual(yield* web.jj.changeId('main', { cwd: web.root }), integrated.repos.find(repo => repo.name === 'web')?.revisions.at(0)?.changeId)
        const git = yield* testGit
        assert.strictEqual(yield* git.text(['log', '-1', '--format=%s'], { cwd: cli.root }), 'feat: touch three repos')

        const again = yield* kernel.invoke(workspacesIntegrate, { thread: 't1' })
        assert.isTrue(again.upToDate)
        assert.isFalse(again.baseAdvanced)

        // Removal forgets every worktree and the thread workspace folder.
        assert.strictEqual((yield* Effect.flip(kernel.invokeEncoded(workspacesRemove.id, { thread: 't1', confirm: false })))._tag, 'InvalidInput')
        const removed = yield* kernel.invoke(workspacesRemove, { thread: 't1', confirm: true })
        assert.strictEqual(removed.path, workspace.path)
        assert.isFalse(yield* fs.exists(workspace.path))
        assert.strictEqual((yield* Effect.flip(kernel.invoke(workspacesGet, { thread: 't1' })))._tag, 'WorkspaceNotFound')
        // Each repository forgot its worktree (a `jj workspace list` and `git worktree list` would name it).
        const listed = yield* api.jj.text(['workspace', 'list'], { cwd: api.root })
        assert.notInclude(listed, 'thread-t1')
        assert.notInclude(yield* git.text(['worktree', 'list'], { cwd: cli.root }), 'thread-t1')
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'unintegrated work in any repository blocks an unforced removal and names the repository',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { project } = yield* folderProject
        const kernel = yield* workspaceKernel()
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 't2', project })
        yield* fs.writeFileString(path.join(workspace.path, 'web', 'page.txt'), 'still here\n')

        const blocked = yield* Effect.flip(kernel.invoke(workspacesRemove, { thread: 't2', confirm: true }))
        assert.strictEqual(blocked._tag, 'WorkspaceHasChanges')
        if (blocked._tag === 'WorkspaceHasChanges')
          assert.isTrue(
            blocked.changed.some(line => line.startsWith('web: ')),
            blocked.changed.join(','),
          )
        assert.isTrue(yield* fs.exists(workspace.path))

        yield* kernel.invoke(workspacesRemove, { thread: 't2', confirm: true, force: true })
        assert.isFalse(yield* fs.exists(workspace.path))
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'a conflicting rebase in one repository stops its base and is reported per repository',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { project, web } = yield* folderProject
        const kernel = yield* workspaceKernel()
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 't3', project })
        yield* fs.writeFileString(path.join(workspace.path, 'web', 'README.md'), 'thread\n')
        yield* kernel.invoke(workspacesSnapshot, { thread: 't3', message: 'thread edit' })

        // web's main moves ahead with its own edit to the same file: the rebase cannot be clean.
        yield* fs.writeFileString(path.join(web.root, 'README.md'), 'main\n')
        yield* web.jj.text(['describe', '-m', 'main edit'], { cwd: web.root })
        yield* web.jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: web.root })
        const mainChangeId = yield* web.jj.changeId('main', { cwd: web.root })
        yield* web.jj.text(['new'], { cwd: web.root })

        const integrated = yield* kernel.invoke(workspacesIntegrate, { thread: 't3' })
        const webRepo = integrated.repos.find(repo => repo.name === 'web')
        assert.isDefined(webRepo)
        assert.isAtLeast(webRepo?.conflicts.length ?? 0, 1)
        assert.isFalse(webRepo?.baseAdvanced)
        assert.strictEqual(yield* web.jj.changeId('main', { cwd: web.root }), mainChangeId)
        assert.isNotNull(integrated.note)
        // The clean repositories still integrated: one action, per-repository outcome.
        assert.isTrue(
          integrated.repos.find(repo => repo.name === 'api')?.upToDate,
          JSON.stringify(integrated.repos.map(repo => ({ name: repo.name, upToDate: repo.upToDate, baseAdvanced: repo.baseAdvanced, note: repo.note }))),
        )

        yield* kernel.invoke(workspacesRemove, { thread: 't3', confirm: true, force: true })
      }).pipe(Effect.provide(services)),
    60_000,
  )
})
