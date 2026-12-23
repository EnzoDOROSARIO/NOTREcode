import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { acquireLock, LockBusy, LockHolderCorrupt } from '../lock.ts'

/**
 * A tool that cannot do its job fails with the tag its caller can branch on, not with a bare `Error`: a lock another
 * process holds and a holder no one can read are outcomes a person meets, so each names its tag and what to do
 * next. Decoding is the assertion: it fails unless the failure carries that tag.
 */

const layer = NodeServices.layer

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
})
