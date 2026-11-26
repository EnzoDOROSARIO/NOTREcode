import * as NodeServices from '@effect/platform-node/NodeServices'
import { definePlugin, type Invocation, Kernel, type KernelShape, withInvocation } from '@maocode/kernel'
import { runKind, runsStart } from '@maocode/runs'
import { node } from '@maocode/storage-sqlite/node'
import { type Message, messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { fsRead, fsWrite } from '@maocode/tools-core/contracts'
import { ShellJobs, Workspace } from '@maocode/tools-core'
import { Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const temporaryFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'checkpoints.db')
}).pipe(Effect.provide(NodeServices.layer))

/** A fresh SQLite file per test. */
const database = Layer.unwrap(Effect.map(temporaryFile, filename => node({ filename })))

/** Services for a test whose installation root is a real temp directory. */
export const servicesAt = (root: string) => Layer.mergeAll(NodeServices.layer, database, Workspace.layer(root), ShellJobs.layer)

export const asThread = (thread: string): Invocation => ({ participant: { id: 'alice', kind: 'human' }, scope: { thread }, correlationId: `corr-${thread}` })

const text = (value: string) => ({ _tag: 'Text' as const, text: value })

const installation: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-installation' }

export const createThread = (kernel: KernelShape, title: string, project?: string) =>
  kernel.invoke(threadsCreate, project === undefined ? { title } : { title, project }).pipe(withInvocation(installation))

export const send = (kernel: KernelShape, thread: string, value: string) =>
  kernel.invoke(messagesSend, { thread, parts: [text(value)] }).pipe(withInvocation(asThread(thread)))

/** Every message of a thread, oldest first. */
export const messagesOf = (kernel: KernelShape, thread: string) => Effect.map(kernel.invoke(messagesList, { thread, limit: 500 }), page => page.messages)

export const textsOf = (messages: ReadonlyArray<Message>): ReadonlyArray<string> =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))

/** The turn body of the fixture kind: edits one file inside the calling thread's workspace, through the real tools. */
const turnBody = (input: { readonly threadId: string; readonly path: string; readonly content: string }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(fsRead, { path: input.path }).pipe(Effect.catchTag('FileNotFound', () => Effect.void))
    yield* kernel.invoke(fsWrite, { path: input.path, content: input.content })
    return { path: input.path }
  })

/**
 * A real `agent.turn` run kind a test drives directly instead of paying for a model: the checkpoint seam
 * (`runs.start`) and the turn body are the same ones @maocode/agent-loop uses.
 */
export const turnPlugin = definePlugin({
  id: 'fixture-turn',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'agent.turn',
      description: 'A test turn that writes one file in the calling thread workspace.',
      input: Schema.Struct({ threadId: Schema.String, path: Schema.String, content: Schema.String }),
      output: Schema.Struct({ path: Schema.String }),
      run: turnBody,
    }),
  ),
})

export const runTurn = (kernel: KernelShape, input: { readonly threadId: string; readonly path: string; readonly content: string }) =>
  kernel.invoke(runsStart, { kind: 'agent.turn', threadId: input.threadId, runId: crypto.randomUUID(), input }).pipe(withInvocation(asThread(input.threadId)))

export const jjEnvironment = { JJ_USER: 'Maocode Test', JJ_EMAIL: 'test@maocode.local' }

/** A git child needs a committer identity in its environment; nothing global is written. */
const gitEnvironment = {
  ...jjEnvironment,
  GIT_AUTHOR_NAME: 'Maocode Test',
  GIT_AUTHOR_EMAIL: 'test@maocode.local',
  GIT_COMMITTER_NAME: 'Maocode Test',
  GIT_COMMITTER_EMAIL: 'test@maocode.local',
}

/** Runs `git` in a directory for test setup only (the plugin has its own adapter). */
const git = (args: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd, env: gitEnvironment, extendEnv: true }))
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        if (exitCode !== 0) return yield* Effect.fail(new Error(`git ${args.join(' ')} failed in ${cwd}: ${stderr}`))
        return stdout
      }),
    )
  })

/** A plain git repository with one commit on `main`. */
export const initGitRepoAt = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(root, { recursive: true })
    yield* git(['init', '-b', 'main'], root)
    yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
    yield* git(['add', '-A'], root)
    yield* git(['-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', 'base'], root)
  })

/** Runs `jj` in a directory for test setup only (the plugin has its own adapter). */
const jj = (args: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make('jj', [...args], { cwd, env: jjEnvironment, extendEnv: true }))
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        if (exitCode !== 0) return yield* Effect.fail(new Error(`jj ${args.join(' ')} failed in ${cwd}: ${stderr}`))
        return stdout
      }),
    )
  })

/** A real JJ repository with a `main` bookmark on its base revision and an empty working copy on top. */
export const initRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.makeTempDirectory()
  yield* initRepoAt(root)
  return root
})

/** A JJ repository at `root`: the layout `initRepo` makes, for a folder of repositories. */
export const initRepoAt = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(root, { recursive: true })
    yield* jj(['git', 'init'], root)
    yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
    yield* jj(['describe', '-m', 'base'], root)
    yield* jj(['bookmark', 'create', 'main', '-r', '@'], root)
    yield* jj(['new'], root)
  })
