import * as NodeServices from '@effect/platform-node/NodeServices'
import { layerNode } from '@notrecode/host'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { Digest } from 'effect/crypto'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type CacheContext, taskKey } from '../cache.ts'
import { readTree } from '../inputs.ts'

/**
 * A task key stands for one argument vector. The runner splits the command once and executes it as argv, so two vectors
 * that render to the same text must still key apart: joining argv with spaces lets a positional value holding a space
 * collide with two positions, and an empty position vanish.
 */
const layer = Layer.mergeAll(NodeServices.layer, layerNode, Digest.layerWebCrypto)

const sh = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd, stdin: 'ignore' }))
      return yield* handle.exitCode
    }),
  )

/** A throwaway checkout holding one tracked fixture, so the tree a key hashes is the one the test wrote. */
const checkout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.writeFileString(path.join(root, 'package.json'), '{}')
  yield* fs.writeFileString(path.join(root, 'fixture.mjs'), 'console.log(process.argv.slice(2))\n')
  yield* sh(root, ['init', '-q'])
  yield* sh(root, ['add', '.'])
  yield* sh(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'])

  const context: CacheContext = {
    cwd: root,
    stores: [],
    trust: 'any',
    trusted: { keys: [] },
    signer: undefined,
    environment: {},
    read: true,
  }
  return { root, context }
})

const keyOf = (context: CacheContext, command: ReadonlyArray<string>) =>
  Effect.flatMap(readTree(context.cwd), tree =>
    Effect.map(taskKey({ task: { name: 'probe', command, roots: ['src'], env: [] }, tree, context }), result => result.key),
  )

describe('task keys and argument boundaries', () => {
  it.effect(
    'keys a value holding a space apart from two positions',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* checkout
          const oneValue = yield* keyOf(repo.context, ['node', 'fixture.mjs', 'one two'])
          const twoValues = yield* keyOf(repo.context, ['node', 'fixture.mjs', 'one', 'two'])
          assert.notStrictEqual(oneValue, twoValues, 'one argument holding a space is not two arguments')
          assert.strictEqual(yield* keyOf(repo.context, ['node', 'fixture.mjs', 'one two']), oneValue, 'the same argv keys the same')
          assert.strictEqual(yield* keyOf(repo.context, ['node', 'fixture.mjs', 'one', 'two']), twoValues)
        }),
      ).pipe(Effect.provide(layer)),
    20_000,
  )

  it.effect(
    'keeps an empty argument in its position',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* checkout
          const emptyLast = yield* keyOf(repo.context, ['node', 'fixture.mjs', ''])
          const absent = yield* keyOf(repo.context, ['node', 'fixture.mjs'])
          assert.notStrictEqual(emptyLast, absent, 'an empty argument is not a missing one')
          const emptyMiddle = yield* keyOf(repo.context, ['node', 'fixture.mjs', '', 'x'])
          assert.notStrictEqual(emptyMiddle, yield* keyOf(repo.context, ['node', 'fixture.mjs', 'x']), 'dropping the empty position collides')
          assert.notStrictEqual(emptyMiddle, yield* keyOf(repo.context, ['node', 'fixture.mjs', 'x', '']), 'the empty position keeps its place')
          assert.notStrictEqual(emptyMiddle, yield* keyOf(repo.context, ['node', 'fixture.mjs', ' ', 'x']), 'an empty argument is not a blank one')
          assert.strictEqual(yield* keyOf(repo.context, ['node', 'fixture.mjs', '', 'x']), emptyMiddle, 'the same argv keys the same on a repeat')
        }),
      ).pipe(Effect.provide(layer)),
    20_000,
  )

  it.effect(
    'keys the same command bytes identically in an equivalent checkout',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const first = yield* checkout
          const second = yield* checkout
          assert.notStrictEqual(first.root, second.root)
          const command = ['node', 'fixture.mjs', 'one two', '']
          assert.strictEqual(yield* keyOf(second.context, command), yield* keyOf(first.context, command), 'the same bytes on another machine match')
        }),
      ).pipe(Effect.provide(layer)),
    20_000,
  )
})
