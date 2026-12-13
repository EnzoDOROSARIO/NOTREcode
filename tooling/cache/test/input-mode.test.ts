import * as NodeServices from '@effect/platform-node/NodeServices'
import { layerNode } from '@notrecode/host'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { Digest } from 'effect/crypto'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type CacheContext, taskKey } from '../cache.ts'
import { readTree, selectInputs, type Tree } from '../inputs.ts'
import type { Task } from '../tasks.ts'

/**
 * A gate runs a tracked script, so whether that script is executable is part of what a cached pass covers: a chmod-only
 * change leaves the bytes identical while it decides whether the gate can run at all. Every test below builds a throwaway
 * git repository with the file mode on — only inside the fixture, never the repository under test — and moves one script
 * between `100644` and `100755` without touching its bytes.
 */

const layer = Layer.mergeAll(NodeServices.layer, layerNode, Digest.layerWebCrypto)

const script = 'scripts/gate.sh'
const bytes = '#!/bin/sh\nexit 0\n'
const commit = ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm']

/** Runs git in the fixture and keeps its stdout: a non-zero exit is a broken fixture, not a product result. */
const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd, stdin: 'ignore' }))
      const stdout = yield* Stream.mkString(Stream.decodeText(handle.stdout))
      const code = Number(yield* handle.exitCode)

      assert.strictEqual(code, 0, `git ${args.join(' ')} must succeed in the fixture`)
      return stdout.trim()
    }),
  )

const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  const at = (file: string) => path.join(root, file)
  yield* fs.makeDirectory(path.join(root, 'scripts'), { recursive: true })
  yield* fs.writeFileString(at('package.json'), '{}\n')
  yield* fs.writeFileString(at(script), bytes)
  yield* git(root, ['init', '-q'])
  // The mode is turned on for this fixture only: a machine whose git config ignores file modes still proves the rule.
  yield* git(root, ['config', 'core.fileMode', 'true'])
  yield* git(root, ['add', '.'])
  yield* git(root, [...commit, 'init'])

  const context: CacheContext = {
    cwd: root,
    stores: [],
    trust: 'any',
    trusted: { keys: [] },
    signer: undefined,
    environment: {},
    read: true,
  }
  return {
    root,
    context,
    executable: fs.chmod(at(script), 0o755),
    plain: fs.chmod(at(script), 0o644),
  }
})

const task: Task = { name: 'gate', command: ['sh', script], roots: ['scripts'], env: [] }

/** The script's id among the task's selected inputs: what a key is built from, read as data. */
const inputId = (tree: Tree) => {
  const found = selectInputs({ tree, roots: task.roots }).find(([file]) => file === script)
  assert.isDefined(found, `${script} is an input of a task rooted at scripts`)
  return found === undefined ? '' : found[1]
}

const idOf = (root: string) => Effect.map(readTree(root), inputId)

const keyOf = (context: CacheContext) => Effect.flatMap(readTree(context.cwd), tree => Effect.map(taskKey({ task, tree, context }), keyed => keyed.key))

describe('cache input identity covers the executable bit', () => {
  it.effect(
    'moves the input id of a script whose only change is its mode, and gives the first id back when it is chmodded back',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* repository
          const blob = yield* git(repo.root, ['hash-object', '--', script])
          const plainId = yield* idOf(repo.root)
          assert.include(plainId, blob, 'a plain script is identified by its own bytes')
          const plainKey = yield* keyOf(repo.context)

          yield* repo.executable
          const executableId = yield* idOf(repo.root)
          assert.include(executableId, blob, 'the bytes did not change')
          assert.notStrictEqual(executableId, plainId, 'the executable bit is part of the content id')
          assert.notStrictEqual(yield* keyOf(repo.context), plainKey, 'a task that runs the script keys differently')

          yield* repo.plain
          assert.strictEqual(yield* idOf(repo.root), plainId, 'a chmod back returns the id the plain script had')
          assert.strictEqual(yield* keyOf(repo.context), plainKey, 'and the key it had')
        }),
      ).pipe(Effect.provide(layer)),
    20_000,
  )

  it.effect(
    'gives one id for a clean, a locally staged and an unstaged executable script, so the three states share a pass',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* repository
          const plainId = yield* idOf(repo.root)

          yield* repo.executable
          const unstaged = yield* idOf(repo.root)
          yield* git(repo.root, ['add', '--', script])
          const staged = yield* idOf(repo.root)
          assert.strictEqual(staged, unstaged, 'a staged mode change and an unstaged one give the same id')
          yield* git(repo.root, [...commit, 'executable'])
          const committed = yield* idOf(repo.root)
          assert.strictEqual(committed, unstaged, 'a committed executable script gives that same id')
          assert.notStrictEqual(committed, plainId, 'and it is not the id of the plain script')

          yield* repo.plain
          yield* git(repo.root, ['add', '--', script])
          yield* git(repo.root, [...commit, 'plain'])
          assert.strictEqual(yield* idOf(repo.root), plainId, 'a committed chmod back returns the plain id')
        }),
      ).pipe(Effect.provide(layer)),
    20_000,
  )
})
