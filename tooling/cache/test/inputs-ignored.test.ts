import * as NodeServices from '@effect/platform-node/NodeServices'
import { layerNode } from '@notrecode/host'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { readTree } from '../inputs.ts'

/**
 * A file can be tracked and still match `.gitignore` (it was added with `git add -f`). Editing it must change the tree like
 * any other tracked edit: `git add` refuses an ignored path, so a reader that adds it without `-f` failed the whole read.
 */

const layer = Layer.mergeAll(NodeServices.layer, layerNode)

const commit = ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm']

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

describe('readTree with a tracked ignored file', () => {
  it.effect('reads an edit to it and still skips untracked ignored files', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const at = (file: string) => path.join(root, file)
      yield* fs.makeDirectory(at('logs'), { recursive: true })
      yield* fs.writeFileString(at('.gitignore'), '*.log\n')
      yield* fs.writeFileString(at('logs/kept.log'), 'before\n')
      yield* git(root, ['init', '-q'])
      yield* git(root, ['add', '.gitignore'])
      yield* git(root, ['add', '-f', 'logs/kept.log'])
      yield* git(root, [...commit, 'init'])
      const before = (yield* readTree(root)).get('logs/kept.log')

      yield* fs.writeFileString(at('logs/kept.log'), 'after\n')
      yield* fs.writeFileString(at('logs/stray.log'), 'untracked\n')
      const tree = yield* readTree(root)

      assert.isDefined(before)
      assert.notStrictEqual(tree.get('logs/kept.log'), before)
      assert.strictEqual(tree.get('logs/kept.log'), `100644 ${yield* git(root, ['hash-object', 'logs/kept.log'])}`)
      assert.isFalse(tree.has('logs/stray.log'))
    }).pipe(Effect.scoped, Effect.provide(layer)),
  )
})
