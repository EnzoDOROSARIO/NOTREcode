import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type KernelShape, makeKernel } from '@maocode/kernel'
import { runsPlugin } from '@maocode/runs'
import { threadsPlugin } from '@maocode/threads'
import { toolsCorePlugin } from '@maocode/tools-core'
import { workspaceJjPlugin } from '@maocode/workspace-jj'
import { workspacesGet } from '@maocode/workspace-jj/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { checkpointsCreate, checkpointsDiff, checkpointsList, checkpointsRewind } from '../src/contracts.ts'
import { checkpointsPlugin, type CheckpointsOptions } from '../src/index.ts'
import { createThread, initGitRepoAt, initRepo, initRepoAt, jjEnvironment, messagesOf, runTurn, send, servicesAt, textsOf, turnPlugin } from './harness.ts'

interface Repo {
  readonly root: string
  readonly kernel: KernelShape
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
}

/**
 * A kernel on a real JJ repository, with `workspace-jj` provisioning a workspace per thread and the checkpoints plugin
 * taking JJ checkpoints. The services live around the whole test (a layer scoped to `makeKernel` would close SQLite).
 */
const withRepo = <A, E>(options: CheckpointsOptions, use: (repo: Repo) => Effect.Effect<A, E>) =>
  Effect.flatMap(initRepo.pipe(Effect.provide(NodeServices.layer)), root =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const kernel = yield* makeKernel([
        runsPlugin(),
        threadsPlugin,
        workspaceJjPlugin({ environment: jjEnvironment, autoWorkspace: { projectRoot: root } }),
        toolsCorePlugin(),
        turnPlugin,
        checkpointsPlugin(options),
      ])
      return yield* use({ root, kernel, fs, path })
    }).pipe(Effect.provide(servicesAt(root))),
  )

const list = (kernel: KernelShape, threadId: string) => kernel.invoke(checkpointsList, { threadId })

describe.concurrent('per-turn checkpoints and rewind (JJ workspace)', () => {
  it.live(
    'turn 1 edits the workspace, turn 2 edits again; a file rewind restores the checkpoint content and a conversation rewind forks the thread',
    () =>
      withRepo({}, repo =>
        Effect.gen(function* () {
          const { kernel, fs, path } = repo
          const thread = yield* createThread(kernel, 'jj turns', repo.root)
          const workspace = yield* kernel.invoke(workspacesGet, { thread: thread.id })
          const file = path.join(workspace.path, 'work.txt')
          const read = () => fs.readFileString(file)

          yield* send(kernel, thread.id, 'write the file')
          const turnOne = yield* runTurn(kernel, { threadId: thread.id, path: 'work.txt', content: 'turn one\n' })
          assert.strictEqual(turnOne.state, 'completed')
          assert.strictEqual(yield* read(), 'turn one\n')

          yield* send(kernel, thread.id, 'edit it again')
          const turnTwo = yield* runTurn(kernel, { threadId: thread.id, path: 'work.txt', content: 'turn two\n' })
          assert.strictEqual(turnTwo.state, 'completed')
          assert.strictEqual(yield* read(), 'turn two\n')

          const listed = yield* list(kernel, thread.id)
          assert.deepStrictEqual(
            listed.map(checkpoint => [checkpoint.messageSeq, checkpoint.kind]),
            [
              [2, 'jj'],
              [1, 'jj'],
            ],
          )
          const [second, first] = listed
          assert.isDefined(second)
          assert.isDefined(first)
          if (second === undefined || first === undefined) return yield* Effect.die('missing checkpoints')
          assert.strictEqual(second.workspacePath, workspace.path)
          assert.isString(second.jjOperationId)
          assert.isString(second.jjChangeId)
          assert.isString(second.jjCommitId)
          assert.strictEqual(second.fileCount, 0)

          const diff = yield* kernel.invoke(checkpointsDiff, { checkpointId: second.id })
          assert.deepStrictEqual(diff.files, [{ path: 'work.txt', change: 'modified' }])

          const refused = yield* Effect.flip(kernel.invokeEncoded(checkpointsRewind.id, { checkpointId: second.id, files: true, confirm: false }))
          assert.strictEqual(refused._tag, 'InvalidInput')
          assert.strictEqual(yield* read(), 'turn two\n')

          // Both halves in one transition: files back to the turn-2 start, conversation forked at the same seq.
          const joint = yield* kernel.invoke(checkpointsRewind, { checkpointId: second.id, files: true, conversation: true, confirm: true })
          assert.deepInclude(joint.files, { kind: 'jj', workspacePath: workspace.path, restored: 1, removed: 0, conflicted: false })
          assert.strictEqual(yield* read(), 'turn one\n', 'the second turn started from "turn one"')
          assert.isDefined(joint.conversation)
          if (joint.conversation === null) return yield* Effect.die('missing fork')
          assert.notStrictEqual(joint.conversation.threadId, thread.id)
          assert.strictEqual(joint.conversation.messageSeq, 2)
          const forkedMessages = yield* messagesOf(kernel, joint.conversation.threadId)
          assert.deepStrictEqual(textsOf(forkedMessages), ['write the file', 'edit it again'])
          assert.isAtLeast((yield* messagesOf(kernel, thread.id)).length, 2, 'the source thread keeps its history')

          const toStart = yield* kernel.invoke(checkpointsRewind, { checkpointId: first.id, files: true, conversation: true, confirm: true })
          assert.deepInclude(toStart.files, { restored: 0, removed: 1 })
          assert.isFalse(yield* fs.exists(file), 'the file did not exist when the first turn started')
          assert.isDefined(toStart.conversation)
          if (toStart.conversation === null) return yield* Effect.die('missing fork')
          assert.strictEqual(toStart.conversation.messageSeq, 1)
          assert.deepStrictEqual(textsOf(yield* messagesOf(kernel, toStart.conversation.threadId)), ['write the file'])
        }),
      ),
    90_000,
  )

  it.live(
    'a broken jj command makes the capture fail as a warning: the turn still completes and records no checkpoint',
    () =>
      withRepo({ jj: { command: 'jj-that-does-not-exist' } }, repo =>
        Effect.gen(function* () {
          const thread = yield* createThread(repo.kernel, 'broken jj', repo.root)
          yield* send(repo.kernel, thread.id, 'write anyway')
          const run = yield* runTurn(repo.kernel, { threadId: thread.id, path: 'work.txt', content: 'still written\n' })
          assert.strictEqual(run.state, 'completed')
          assert.deepStrictEqual(yield* list(repo.kernel, thread.id), [])
        }),
      ),
    90_000,
  )
})

describe.concurrent('per-turn checkpoints and rewind (multi-repo workspace)', () => {
  /**
   * A project folder of two JJ repositories, with `workspace-jj` provisioning one thread workspace that branches both and
   * the checkpoints plugin recording one commit id per repository.
   */
  const withFolder = <A, E>(
    options: CheckpointsOptions,
    use: (repo: {
      readonly project: string
      readonly kernel: KernelShape
      readonly fs: FileSystem.FileSystem
      readonly path: Path.Path
    }) => Effect.Effect<A, E>,
  ) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectory({ prefix: 'maocode-checkpoints-multi-' })
      const project = path.join(root, 'workspace')
      yield* fs.makeDirectory(project, { recursive: true })
      yield* initRepoAt(path.join(project, 'api'))
      yield* initRepoAt(path.join(project, 'web'))
      yield* initGitRepoAt(path.join(project, 'cli'))
      return { project, fs, path }
    }).pipe(
      Effect.provide(NodeServices.layer),
      Effect.flatMap(({ project, fs, path }) =>
        Effect.gen(function* () {
          const kernel = yield* makeKernel([
            runsPlugin(),
            threadsPlugin,
            workspaceJjPlugin({ environment: jjEnvironment, autoWorkspace: { projectRoot: project } }),
            toolsCorePlugin(),
            turnPlugin,
            checkpointsPlugin(options),
          ])
          return yield* use({ project, kernel, fs, path })
        }).pipe(Effect.provide(servicesAt(project))),
      ),
    )

  it.live(
    'a workspace that spans repositories records one commit per repository, diffs both, and rewinds both in one action',
    () =>
      withFolder({}, ({ kernel, fs, path }) =>
        Effect.gen(function* () {
          const thread = yield* createThread(kernel, 'multi checkpoints')
          yield* send(kernel, thread.id, 'write in both repositories')
          const workspace = yield* kernel.invoke(workspacesGet, { thread: thread.id })
          assert.strictEqual(workspace.vcs, 'multi')

          const checkpoint = yield* kernel.invoke(checkpointsCreate, { threadId: thread.id, label: 'before edits' })
          assert.strictEqual(checkpoint.kind, 'repos')
          assert.strictEqual(checkpoint.fileCount, 0)
          assert.deepStrictEqual(
            checkpoint.repos.map(repo => [repo.name, repo.vcs]),
            [
              ['api', 'jj'],
              ['cli', 'git'],
              ['web', 'jj'],
            ],
          )
          for (const repo of checkpoint.repos) {
            assert.isString(repo.commitId)
            assert.isString(repo.changeId)
            // Git has no operation log; the JJ members do.
            assert.strictEqual(repo.vcs === 'git', repo.operationId === null)
          }

          yield* fs.writeFileString(path.join(workspace.path, 'api', 'a.txt'), 'api work\n')
          yield* fs.writeFileString(path.join(workspace.path, 'web', 'w.txt'), 'web work\n')
          yield* fs.writeFileString(path.join(workspace.path, 'cli', 'c.txt'), 'cli work\n')
          yield* fs.writeFileString(path.join(workspace.path, 'api', 'README.md'), 'api edited\n')
          yield* fs.writeFileString(path.join(workspace.path, 'web', 'README.md'), 'web edited\n')
          yield* fs.writeFileString(path.join(workspace.path, 'cli', 'README.md'), 'cli edited\n')

          const diff = yield* kernel.invoke(checkpointsDiff, { checkpointId: checkpoint.id })
          assert.deepStrictEqual(diff.files, [
            { path: 'api/a.txt', change: 'added' },
            { path: 'api/README.md', change: 'modified' },
            { path: 'cli/c.txt', change: 'added' },
            { path: 'cli/README.md', change: 'modified' },
            { path: 'web/README.md', change: 'modified' },
            { path: 'web/w.txt', change: 'added' },
          ])

          const rewound = yield* kernel.invoke(checkpointsRewind, { checkpointId: checkpoint.id, files: true, confirm: true })
          assert.isDefined(rewound.files)
          if (rewound.files === null) return yield* Effect.die('missing file rewind')
          assert.strictEqual(rewound.files.kind, 'repos')
          assert.strictEqual(rewound.files.restored, 3)
          assert.strictEqual(rewound.files.removed, 3)
          assert.isFalse(rewound.files.conflicted)
          assert.deepStrictEqual(
            rewound.files.repos.map(repo => [repo.name, repo.restored, repo.removed]),
            [
              ['api', 1, 1],
              ['cli', 1, 1],
              ['web', 1, 1],
            ],
          )
          assert.isFalse(yield* fs.exists(path.join(workspace.path, 'cli', 'c.txt')))
          assert.strictEqual(yield* fs.readFileString(path.join(workspace.path, 'cli', 'README.md')), 'base\n')
          assert.isFalse(yield* fs.exists(path.join(workspace.path, 'api', 'a.txt')))
          assert.isFalse(yield* fs.exists(path.join(workspace.path, 'web', 'w.txt')))
          assert.strictEqual(yield* fs.readFileString(path.join(workspace.path, 'api', 'README.md')), 'base\n')
          assert.strictEqual(yield* fs.readFileString(path.join(workspace.path, 'web', 'README.md')), 'base\n')
        }),
      ),
    90_000,
  )
})
