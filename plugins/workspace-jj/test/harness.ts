import { NodeServices } from '@effect/platform-node'
import { type Invocation, makeKernel } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { threadsPlugin } from '@maocode/threads'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { workspaceJjPlugin } from '../src/index.ts'
import { makeGit } from '../src/git.ts'
import { makeJj } from '../src/jj.ts'

const temporaryFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'workspaces.db')
}).pipe(Effect.provide(NodeServices.layer))

/** A fresh SQLite file per test. */
export const database = Layer.unwrap(Effect.map(temporaryFile, filename => node({ filename })))

/** JJ has no identity on a fresh machine: the child processes get one explicitly instead of touching the user's config. */
export const jjEnvironment = { JJ_USER: 'Maocode Test', JJ_EMAIL: 'test@maocode.local' }

/** Git needs a committer too, and a local submodule needs the file protocol: both are set per child, never globally. */
export const gitEnvironment = {
  ...jjEnvironment,
  GIT_AUTHOR_NAME: 'Maocode Test',
  GIT_AUTHOR_EMAIL: 'test@maocode.local',
  GIT_COMMITTER_NAME: 'Maocode Test',
  GIT_COMMITTER_EMAIL: 'test@maocode.local',
  GIT_ALLOW_PROTOCOL: 'file',
}

/** Where `workspace.root` falls back when the calling thread has no workspace. */
export const installationRoot = '/maocode-installation'

/** Everything the kernel and the plugins need, provided once per test. */
export const services = Layer.mergeAll(NodeServices.layer, database, Workspace.layer(installationRoot), ShellJobs.layer)

/**
 * The absolute path of an installed binary, found on `PATH` without spawning a shell: a spawned command gets an absolute
 * executable, which is what keeps these tests fast on a Nix machine where a PATH exec can stall.
 */
export const executable = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const directory of (globalThis.process.env.PATH ?? '').split(':')) {
      if (directory.length === 0) continue
      const candidate = path.join(directory, name)
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate
    }
    return yield* Effect.die(new Error(`${name} is not installed on PATH`))
  }).pipe(Effect.provide(NodeServices.layer))

/** The workspace plugin plus the tools-core default `workspace.root` implementation it falls back to. */
export const workspaceKernel = (options: { readonly environment?: Readonly<Record<string, string | undefined>> } = {}) =>
  Effect.gen(function* () {
    const jj = yield* executable('jj')
    const git = yield* executable('git')
    return yield* makeKernel([
      workspaceJjPlugin({
        command: jj,
        git: { command: git },
        environment: options.environment ?? gitEnvironment,
      }),
      toolsCorePlugin(),
    ])
  })

/** Threads and workspaces in one kernel, with auto-workspace on when `projectRoot` is given. */
export const autoWorkspaceKernel = (projectRoot?: string) =>
  Effect.gen(function* () {
    const jj = yield* executable('jj')
    const git = yield* executable('git')
    return yield* makeKernel([
      threadsPlugin,
      workspaceJjPlugin({
        command: jj,
        git: { command: git },
        environment: gitEnvironment,
        ...(projectRoot === undefined ? {} : { autoWorkspace: { projectRoot } }),
      }),
      toolsCorePlugin(),
    ])
  })

export const asThread = (thread: string): Invocation => ({ participant: { id: 'alice', kind: 'human' }, scope: { thread }, correlationId: `corr-${thread}` })

/** A project repository with a `main` bookmark and an empty working-copy change on top of it. */
export const initRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const command = yield* executable('jj')
  const jj = yield* makeJj({ command, environment: jjEnvironment })
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-repo-' })
  yield* jj.text(['git', 'init'], { cwd: root })
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj.text(['describe', '-m', 'base'], { cwd: root })
  yield* jj.text(['bookmark', 'create', 'main', '-r', '@'], { cwd: root })
  yield* jj.text(['new'], { cwd: root })
  return { root, jj }
})

/** A jj repository at `root`: the same layout `initRepo` makes, for a folder-of-repositories project. */
export const initRepoAt = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const command = yield* executable('jj')
    const jj = yield* makeJj({ command, environment: jjEnvironment })
    yield* fs.makeDirectory(root, { recursive: true })
    yield* jj.text(['git', 'init'], { cwd: root })
    yield* fs.writeFileString(path.join(root, 'README.md'), `${path.basename(root)} base\n`)
    yield* jj.text(['describe', '-m', 'base'], { cwd: root })
    yield* jj.text(['bookmark', 'create', 'main', '-r', '@'], { cwd: root })
    yield* jj.text(['new'], { cwd: root })
    return { root, jj }
  })

/** The test's git adapter: an absolute executable and a committer identity in the child environment. */
export const testGit = Effect.gen(function* () {
  return yield* makeGit({ command: yield* executable('git'), environment: gitEnvironment })
})

/** A plain git repository with one commit on `main`; `fileProtocol` lets a test add it as a local submodule. */
export const initGitRepo = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const git = yield* testGit
    yield* fs.makeDirectory(root, { recursive: true })
    yield* git.text(['init', '-b', 'main'], { cwd: root })
    yield* fs.writeFileString(path.join(root, 'README.md'), `${path.basename(root)} base\n`)
    yield* git.text(['add', '-A'], { cwd: root })
    yield* git.text(['-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', 'base'], { cwd: root })
    return { root, git }
  })
