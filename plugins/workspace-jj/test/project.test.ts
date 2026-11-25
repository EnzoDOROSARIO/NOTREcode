import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { workspacesProject } from '../src/contracts.ts'
import { services, workspaceKernel } from './harness.ts'

/** Makes a directory that only carries the marker a repository root has; project resolution never runs a VCS command. */
const marker = (directory: string, name: '.jj' | '.git') =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(directory, name), { recursive: true })
  })

const write = (file: string, content: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFileString(file, content)
  })

describe('project resolution', () => {
  it.live('a single repository is one entry, whichever version control system owns it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const kernel = yield* workspaceKernel()
      const root = yield* fs.makeTempDirectoryScoped()
      const jjRepo = path.join(root, 'jj-app')
      const gitRepo = path.join(root, 'git-app')
      yield* marker(jjRepo, '.jj')
      yield* marker(gitRepo, '.git')

      const jj = yield* kernel.invoke(workspacesProject, { project: jjRepo })
      assert.strictEqual(jj.kind, 'single')
      assert.strictEqual(jj.source, 'repo')
      assert.deepStrictEqual(
        jj.repos.map(repo => [repo.name, repo.project, repo.vcs, repo.role, repo.base]),
        [['jj-app', jjRepo, 'jj', 'member', null]],
      )
      assert.deepStrictEqual(jj.skipped, [])

      const git = yield* kernel.invoke(workspacesProject, { project: gitRepo })
      assert.strictEqual(git.repos[0]?.vcs, 'git')

      // A path inside a repository is that project, exactly as workspaces.create treats it today.
      const nested = path.join(jjRepo, 'packages', 'app')
      yield* fs.makeDirectory(nested, { recursive: true })
      const inside = yield* kernel.invoke(workspacesProject, { project: nested })
      assert.strictEqual(inside.kind, 'single')
      assert.strictEqual(inside.repos[0]?.project, nested)
    }).pipe(Effect.provide(services)),
  )

  it.live('a folder of repositories is an explicit set, sorted by name', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const kernel = yield* workspaceKernel()
      const root = yield* fs.makeTempDirectoryScoped()
      yield* marker(path.join(root, 'alpha'), '.jj')
      yield* marker(path.join(root, 'beta'), '.git')
      // Not repositories: never branched, never an entry.
      yield* fs.makeDirectory(path.join(root, 'docs'), { recursive: true })
      yield* fs.makeDirectory(path.join(root, '.hidden'), { recursive: true })

      const project = yield* kernel.invoke(workspacesProject, { project: root })
      assert.strictEqual(project.kind, 'multi')
      assert.strictEqual(project.source, 'folder')
      assert.strictEqual(project.root, root)
      assert.deepStrictEqual(
        project.repos.map(repo => [repo.name, repo.vcs]),
        [
          ['alpha', 'jj'],
          ['beta', 'git'],
        ],
      )
    }).pipe(Effect.provide(services)),
  )

  it.live('a .code-workspace file names its repositories, tolerates comments, and reports non-repository folders', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const kernel = yield* workspaceKernel()
      const root = yield* fs.makeTempDirectoryScoped()
      yield* marker(path.join(root, 'api'), '.jj')
      yield* marker(path.join(root, 'web'), '.git')
      yield* fs.makeDirectory(path.join(root, 'docs'), { recursive: true })
      const file = path.join(root, 'team.code-workspace')
      yield* write(
        file,
        `{
          // the API and the web app, renamed
          "folders": [
            { "path": "api", "name": "backend" },
            "web",
            /* not a repository */
            "docs"
          ]
        }`,
      )

      const project = yield* kernel.invoke(workspacesProject, { project: file })
      assert.strictEqual(project.kind, 'multi')
      assert.strictEqual(project.source, 'code-workspace')
      assert.strictEqual(project.root, root)
      assert.deepStrictEqual(
        project.repos.map(repo => [repo.name, repo.vcs]),
        [
          ['backend', 'jj'],
          ['web', 'git'],
        ],
      )
      assert.deepStrictEqual(project.skipped, ['docs'])

      // The folder holds repositories too, so it resolves to them; the workspace file is for when it does not.
      const viaFolder = yield* kernel.invoke(workspacesProject, { project: root })
      assert.strictEqual(viaFolder.source, 'folder')
    }).pipe(Effect.provide(services)),
  )

  it.live('a folder whose only workspace file names the repositories resolves to that file', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const kernel = yield* workspaceKernel()
      const root = yield* fs.makeTempDirectoryScoped()
      yield* marker(path.join(root, 'services', 'api'), '.jj')
      yield* write(path.join(root, 'team.code-workspace'), '{ "folders": [{ "path": "services/api" }] }')

      // The folder holds no repository itself, so its workspace file names the project. A .code-workspace file is always
      // an explicit set, even with one folder: the workspace root holds the worktree.
      const project = yield* kernel.invoke(workspacesProject, { project: root })
      assert.strictEqual(project.source, 'code-workspace')
      assert.strictEqual(project.kind, 'multi')
      assert.deepStrictEqual(
        project.repos.map(repo => repo.name),
        ['api'],
      )
    }).pipe(Effect.provide(services)),
  )

  it.live('a git repository with submodules lists the superproject and each submodule', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const kernel = yield* workspaceKernel()
      const root = yield* fs.makeTempDirectoryScoped()
      yield* marker(path.join(root, 'super'), '.git')
      yield* write(path.join(root, 'super', '.gitmodules'), '[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = ../lib\n')
      yield* marker(path.join(root, 'super', 'vendor', 'lib'), '.git')

      const project = yield* kernel.invoke(workspacesProject, { project: path.join(root, 'super') })
      assert.strictEqual(project.kind, 'multi')
      assert.strictEqual(project.source, 'submodules')
      assert.deepStrictEqual(
        project.repos.map(repo => [repo.name, repo.role, repo.project]),
        [
          ['super', 'member', path.join(root, 'super')],
          ['vendor-lib', 'submodule', path.join(root, 'super', 'vendor', 'lib')],
        ],
      )
    }).pipe(Effect.provide(services)),
  )

  it.live('a path that is not a project fails with a recovery hint', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const kernel = yield* workspaceKernel()
      const root = yield* fs.makeTempDirectoryScoped()
      const empty = path.join(root, 'empty')
      yield* fs.makeDirectory(empty)

      const missing = yield* Effect.flip(kernel.invoke(workspacesProject, { project: path.join(root, 'nope') }))
      assert.strictEqual(missing._tag, 'WorkspaceProjectNotFound')
      assert.include(missing.hint, '.code-workspace')

      const notProject = yield* Effect.flip(kernel.invoke(workspacesProject, { project: empty }))
      assert.strictEqual(notProject._tag, 'WorkspaceProjectNotFound')

      const plainFile = path.join(root, 'notes.txt')
      yield* write(plainFile, 'hi')
      const file = yield* Effect.flip(kernel.invoke(workspacesProject, { project: plainFile }))
      assert.strictEqual(file._tag, 'WorkspaceProjectNotFound')
    }).pipe(Effect.provide(services)),
  )
})
