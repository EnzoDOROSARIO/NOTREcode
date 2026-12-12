import { layerNode } from '@notrecode/host'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type CacheContext, CacheFailed, runVitest } from '../../cache/cache.ts'
import { acquireLock, LockBusy, LockHolderCorrupt } from '../lock.ts'

/**
 * A tool that cannot do its job fails with the tag its caller can branch on, not with a bare `Error`: a lock another
 * process holds, a holder no one can read, and a vitest project that does not exist are all outcomes a person meets, so
 * each names its tag and what to do next. Decoding is the assertion: it fails unless the failure carries that tag.
 */

const layer = Layer.mergeAll(
  NodeServices.layer,
  layerNode,
  Digest.layerWebCrypto,
  Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
  FetchHttpClient.layer,
)

describe('tooling failures are tagged', () => {
  it.effect('reports a recovery guard another process holds as LockBusy', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const lock = path.join(root, 'host.lock')
      yield* fs.makeDirectory(`${lock}.recovery`)
      const busy = yield* Schema.decodeUnknownEffect(LockBusy)(
        yield* Effect.flip(acquireLock({ lock, pid: 1, token: 'theirs', isAlive: () => Effect.succeed(true) })),
      )
      expect(busy.hint).toContain('recovery')
      expect(yield* fs.exists(lock)).toBe(false)
    }).pipe(Effect.provide(layer)),
  )

  it.effect('reports an unreadable holder as LockHolderCorrupt', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const lock = path.join(root, 'host.lock')
      yield* fs.makeDirectory(lock)
      yield* fs.writeFileString(path.join(lock, 'pid'), 'not a holder\n')
      const corrupt = yield* Schema.decodeUnknownEffect(LockHolderCorrupt)(
        yield* Effect.flip(acquireLock({ lock, pid: 1, token: 'mine', isAlive: () => Effect.succeed(true) })),
      )
      expect(corrupt.message).toContain('pid')
      expect(corrupt.hint.length).toBeGreaterThan(0)
    }).pipe(Effect.provide(layer)),
  )

  it.effect('reports an unknown vitest project as CacheFailed', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const root = yield* fs.makeTempDirectoryScoped()
      // A throwaway repository, so the tree this run hashes is the one the test wrote; vitest itself resolves against
      // this checkout's config, where no project carries the name below.
      yield* spawner.exitCode(ChildProcess.make('git', ['init', '-q'], { cwd: root, stdin: 'ignore' }))
      const context: CacheContext = { cwd: root, stores: [], trust: 'any', trusted: { keys: [] }, signer: undefined, environment: {}, read: true }
      const failed = yield* Schema.decodeUnknownEffect(CacheFailed)(
        yield* Effect.flip(runVitest({ context, projects: ['no-such-project'], filters: [], cacheable: ['unit'] })),
      )
      expect(failed.message).toContain('no-such-project')
      expect(failed.hint.length).toBeGreaterThan(0)
    }).pipe(Effect.provide(layer)),
  )
})
