import { NodeServices } from '@effect/platform-node'
import { type Invocation, makeKernel } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { threadsPlugin } from '@maocode/threads'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { workspaceJjPlugin } from '../src/index.ts'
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

/** Where `workspace.root` falls back when the calling thread has no JJ workspace. */
export const installationRoot = '/maocode-installation'

/** Everything the kernel and the plugins need, provided once per test. */
export const services = Layer.mergeAll(NodeServices.layer, database, Workspace.layer(installationRoot), ShellJobs.layer)

/** The workspace plugin plus the tools-core default `workspace.root` implementation it falls back to. */
export const workspaceKernel = () => makeKernel([workspaceJjPlugin({ environment: jjEnvironment }), toolsCorePlugin()])

/** Threads and workspaces in one kernel, with auto-workspace on when `projectRoot` is given. */
export const autoWorkspaceKernel = (projectRoot?: string) =>
  makeKernel([
    threadsPlugin,
    workspaceJjPlugin(projectRoot === undefined ? { environment: jjEnvironment } : { environment: jjEnvironment, autoWorkspace: { projectRoot } }),
    toolsCorePlugin(),
  ])

export const asThread = (thread: string): Invocation => ({ participant: { id: 'alice', kind: 'human' }, scope: { thread }, correlationId: `corr-${thread}` })

/** A project repository with a `main` bookmark and an empty working-copy change on top of it. */
export const initRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const jj = yield* makeJj({ environment: jjEnvironment })
  const root = yield* fs.makeTempDirectoryScoped()
  yield* jj.text(['git', 'init'], { cwd: root })
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj.text(['describe', '-m', 'base'], { cwd: root })
  yield* jj.text(['bookmark', 'create', 'main', '-r', '@'], { cwd: root })
  yield* jj.text(['new'], { cwd: root })
  return { root, jj }
})
