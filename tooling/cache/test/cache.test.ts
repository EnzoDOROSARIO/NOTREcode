import * as NodeServices from '@effect/platform-node/NodeServices'
import { layerNode } from '@notrecode/host'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type CacheContext, runTask, taskKey } from '../cache.ts'
import { readTree } from '../inputs.ts'
import { type Entry, Stores } from '../store.ts'

const { generateSigner, localStore, lookup, sign, signerFromSeed, verify } = Stores
import type { Task } from '../tasks.ts'

/**
 * A key moves exactly when an input moves. Each test builds a throwaway git repository, so the tree it hashes is the one
 * the test wrote, and runs a real task (`node -e`) through the real local store.
 */
const layer = Layer.mergeAll(
  NodeServices.layer,
  layerNode,
  FetchHttpClient.layer,
  Digest.layerWebCrypto,
  Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
)

const sh = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd, stdin: 'ignore' }))
      return yield* handle.exitCode
    }),
  )

const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  const write = (file: string, text: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
      yield* fs.writeFileString(path.join(root, file), text)
    })
  yield* write('package.json', '{}')
  yield* write('src/a.ts', 'export const a = 1\n')
  yield* write('plans/notes.md', 'notes\n')
  yield* write('.gitignore', 'out/\n')
  yield* sh(root, ['init', '-q'])
  yield* sh(root, ['add', '.'])
  yield* sh(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'])
  const store = yield* fs.makeTempDirectoryScoped()

  const context: CacheContext = {
    cwd: root,
    stores: [localStore(store)],
    trust: 'any',
    trusted: { keys: [] },
    signer: undefined,
    environment: {},
    read: true,
  }
  return { root, write, remove: (file: string) => fs.remove(path.join(root, file)), context }
})

const task: Task = { name: 'probe', command: ['node', '-e', ''], roots: ['src'], env: ['PROBE_MODE'] }

const keyOf = (context: CacheContext, probe: Task = task) =>
  Effect.flatMap(readTree(context.cwd), tree => Effect.map(taskKey({ task: probe, tree, context }), result => result.key))

describe('task keys', () => {
  it.effect(
    'move with an edited, added or deleted input, an env value or the command, and not with a file outside the roots',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* repository
          const base = yield* keyOf(repo.context)
          yield* repo.write('plans/notes.md', 'other notes\n')
          yield* repo.write('out/build.js', 'ignored\n')
          assert.strictEqual(yield* keyOf(repo.context), base, 'a file outside the roots or ignored must not move the key')
          yield* repo.write('src/a.ts', 'export const a = 2\n')
          const edited = yield* keyOf(repo.context)
          assert.notStrictEqual(edited, base)
          yield* repo.write('src/a.ts', 'export const a = 1\n')
          assert.strictEqual(yield* keyOf(repo.context), base, 'the same bytes give the same key again')
          yield* repo.write('src/b.ts', 'export const b = 1\n')
          const added = yield* keyOf(repo.context)
          assert.notStrictEqual(added, base)
          yield* repo.remove('src/b.ts')
          yield* repo.remove('src/a.ts')
          assert.notStrictEqual(yield* keyOf(repo.context), base, 'a deleted input moves the key')
          yield* repo.write('src/a.ts', 'export const a = 1\n')
          yield* repo.write('package.json', '{"type":"module"}')
          assert.notStrictEqual(yield* keyOf(repo.context), base, 'a top-level file is an input of every task')
          yield* repo.write('package.json', '{}')
          assert.strictEqual(yield* keyOf(repo.context), base)
          assert.notStrictEqual(yield* keyOf({ ...repo.context, environment: { PROBE_MODE: 'x' } }), base)
          assert.notStrictEqual(yield* keyOf(repo.context, { ...task, command: ['node', '-e', '', 'x'] }), base)
        }),
      ).pipe(Effect.provide(layer)),
    20_000,
  )
})

describe('runTask', () => {
  it.effect(
    'reuses a pass for the same inputs, runs again once an input changes, and never stores a failure',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* repository
          const first = yield* runTask({ task, context: repo.context })
          assert.isTrue(first.ok)
          assert.isUndefined(first.hit)
          const second = yield* runTask({ task, context: repo.context })
          assert.isDefined(second.hit, 'the same inputs reuse the stored pass')
          yield* repo.write('src/a.ts', 'export const a = 3\n')
          const third = yield* runTask({ task, context: repo.context })
          assert.isUndefined(third.hit, 'an edited input invalidates the pass')
          const failing: Task = { ...task, name: 'fails', command: ['node', '-e', 'throw 3'] }
          assert.isFalse((yield* runTask({ task: failing, context: repo.context })).ok)
          const again = yield* runTask({ task: failing, context: repo.context })
          assert.isFalse(again.ok)
          assert.isUndefined(again.hit, 'a failure is never served from the cache')
        }),
      ).pipe(Effect.provide(layer)),
    20_000,
  )
  it.effect(
    'a failure carries its whole output: the static diff reads every finding, not the last 40 lines (#2874)',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* repository
          const noisy: Task = { ...task, name: 'noisy', command: ['node', '-e', 'for (let n = 1; n <= 60; n++) console.log(`finding ${n}`); process.exit(1)'] }
          const outcome = yield* runTask({ task: noisy, context: repo.context })
          assert.isFalse(outcome.ok)
          assert.include(outcome.detail, 'finding 1\n')
          assert.include(outcome.detail, 'finding 60')
        }),
      ).pipe(Effect.provide(layer)),
    20_000,
  )
})

describe('signed entries', () => {
  it.effect(
    'count only when a trusted key signed exactly these bytes',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const trustedPair = yield* generateSigner()
          const strangerPair = yield* generateSigner()
          const trusted = { keys: [{ name: 'ci', publicKey: trustedPair.publicKey }] }
          const entry: Entry = { version: 1, key: 'k'.repeat(64), task: 'probe', ok: true, millis: 1, at: '2026-11-28T00:00:00.000Z', log: '' }
          const signed = yield* sign({ entry, signer: signerFromSeed({ name: 'ci', seed: trustedPair.seed }) })
          assert.isTrue(yield* verify({ entry: signed, trusted }))
          assert.isFalse(yield* verify({ entry: { ...signed, log: 'planted' }, trusted }), 'a changed field breaks the signature')
          assert.isFalse(yield* verify({ entry: { ...signed, key: 'j'.repeat(64) }, trusted }), 'a signature cannot be moved to another key')
          const stranger = yield* sign({ entry, signer: signerFromSeed({ name: 'ci', seed: strangerPair.seed }) })
          assert.isFalse(yield* verify({ entry: stranger, trusted }), 'a key not in trusted-keys.json cannot pose as ci')
          const directory = yield* fs.makeTempDirectoryScoped()
          const store = localStore(directory)
          yield* store.put(entry)
          assert.isTrue(
            Option.isSome(yield* lookup({ stores: [store], key: entry.key, trust: 'any', trusted })),
            'an unsigned local entry serves the inner loop',
          )
          assert.isTrue(Option.isNone(yield* lookup({ stores: [store], key: entry.key, trust: 'signed', trusted })), 'a gate needs a signature')
          yield* store.put(signed)
          assert.isTrue(Option.isSome(yield* lookup({ stores: [store], key: entry.key, trust: 'signed', trusted })))
        }),
      ).pipe(Effect.provide(layer)),
    20_000,
  )
})
