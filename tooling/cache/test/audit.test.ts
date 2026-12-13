import * as NodeServices from '@effect/platform-node/NodeServices'
import { layerNode } from '@notrecode/host'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { audit, exitCodeOf } from '../audit.ts'
import { type CacheContext, taskKey } from '../cache.ts'
import { readTree } from '../inputs.ts'
import { type Entry, Stores } from '../store.ts'
import type { Task } from '../tasks.ts'

const { generateSigner, localStore, lookup, sign, signerFromSeed } = Stores

/**
 * The audit reruns a task whose signed pass the store already holds and compares the two verdicts, so the fixture has to
 * hold a pass its command can no longer earn. Each test builds a throwaway git repository and writes the entry itself,
 * signed by a trusted key, for the exact key the failing command would compute: the disagreement is the command's, not a
 * forged key.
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

/** A git checkout, an empty local store, and a key whose name is what `trusted-keys.json` lists. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'package.json'), '{}\n')
  yield* fs.writeFileString(path.join(root, 'src/a.ts'), 'export const a = 1\n')
  yield* sh(root, ['init', '-q'])
  yield* sh(root, ['add', '.'])
  yield* sh(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'])
  const directory = yield* fs.makeTempDirectoryScoped()
  const pair = yield* generateSigner()

  const store = localStore(directory)
  const context: CacheContext = {
    cwd: root,
    stores: [store],
    trust: 'signed',
    trusted: { keys: [{ name: 'ci', publicKey: pair.publicKey }] },
    signer: undefined,
    environment: {},
    read: true,
  }
  /** The pass the store claims for this task, signed as the trusted key would have signed it. */
  const storePass = (task: Task, at: string) =>
    Effect.gen(function* () {
      const { key } = yield* taskKey({ task, tree: yield* readTree(root), context })
      const entry: Entry = { version: 1, key, task: task.name, ok: true, millis: 5, at, log: '' }
      yield* store.put(yield* sign({ entry, signer: signerFromSeed({ name: 'ci', seed: pair.seed }) }))

      return key
    })
  const stored = (key: string) => lookup({ stores: [store], key, trust: 'signed', trusted: context.trusted })
  return { context, storePass, stored }
})

/** The same name and roots, a command that no longer passes: the pass in the store was earned by something else. */
const failing: Task = { name: 'probe', command: ['node', '-e', 'process.exit(1)'], roots: ['src'], env: [] }

describe('audit', () => {
  it.live(
    'reports a stored pass the same inputs no longer earn, keeps it until --drop, and is clean after',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* fixture
          const key = yield* f.storePass(failing, '2026-01-01T00:00:00.000Z')

          const first = yield* audit({ context: f.context, tasks: [failing], since: undefined, drop: false })
          assert.lengthOf(first.rows, 1, 'the rerun disagrees with the stored pass')
          assert.strictEqual(first.rows[0]?.task, 'probe')
          assert.strictEqual(first.rows[0]?.key, key)
          assert.strictEqual(first.rows[0]?.writer, 'ci')
          assert.isTrue(first.rows[0]?.stored)
          assert.isFalse(first.rows[0]?.fresh)
          assert.strictEqual(exitCodeOf(first), 1, 'a disagreement fails the audit')
          assert.isTrue(Option.isSome(yield* f.stored(key)), 'without --drop nothing is deleted')

          const dropped = yield* audit({ context: f.context, tasks: [failing], since: undefined, drop: true })
          assert.lengthOf(dropped.rows, 1)
          assert.lengthOf(dropped.rows[0]?.dropped ?? [], 1, 'the store that held it removed it')
          assert.isTrue(Option.isNone(yield* f.stored(key)), '--drop deletes the disagreeing entry')

          const second = yield* audit({ context: f.context, tasks: [failing], since: undefined, drop: false })
          assert.lengthOf(second.rows, 0, 'nothing is left to disagree with')
          assert.strictEqual(exitCodeOf(second), 0)
        }),
      ).pipe(Effect.provide(layer)),
    30_000,
  )

  it.live(
    'audits only the passes earned inside --since, and reads a duration or an instant',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* fixture
          yield* f.storePass(failing, '2026-01-01T00:00:00.000Z')

          const windowed = yield* audit({ context: f.context, tasks: [failing], since: '24h', drop: false })
          assert.lengthOf(windowed.rows, 0, 'a pass from January is outside the last day')
          assert.strictEqual(windowed.checked, 0)
          assert.strictEqual(windowed.skipped, 1)

          const seen = yield* audit({ context: f.context, tasks: [failing], since: '2026-01-01T00:00:00.000Z', drop: false })
          assert.lengthOf(seen.rows, 1, 'an instant names every pass earned at or after it')
        }),
      ).pipe(Effect.provide(layer)),
    30_000,
  )
})
