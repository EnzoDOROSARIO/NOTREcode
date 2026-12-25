import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { makeMoveCleanup } from '../src/move-cleanup.ts'
import { platformLayer } from './cluster.ts'

/**
 * A pass visits an older epoch's records oldest first, and a bounded pass leaves the newest for the next one. The test
 * clock stands still, so every record here is acquired in the same millisecond: the order must still be the order they
 * were acquired in, not the order of their ids.
 */
describe('move cleanup order', () => {
  it.effect('records acquired in the same millisecond are visited in the order they were acquired', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'move-cleanup-order-' })
      const cleanup = yield* makeMoveCleanup({ fs, path, homeDirectory: home, blobDirectory: path.join(home, 'blobs'), worker: 'worker-1' })
      const acquired = [
        { kind: 'spool', key: 'move-1' },
        { kind: 'root', key: 'runs/snapshot-a' },
        { kind: 'route', key: 'route-1' },
      ] as const
      for (const record of acquired) {
        const file = path.join(home, record.kind, record.key)
        yield* fs.makeDirectory(path.dirname(file), { recursive: true })
        yield* fs.writeFileString(file, record.key)
        yield* cleanup.acquire({ ...record, title: record.key, path: file, epoch: 'worker-1:0' })
      }

      const bounded = yield* cleanup.reconcile({ limit: 2 })
      assert.deepStrictEqual(
        bounded.receipts.map(receipt => [receipt.id, receipt.state]),
        [
          ['spool:move-1', 'reaped'],
          ['root:runs/snapshot-a', 'reaped'],
        ],
      )
      const rest = yield* cleanup.reconcile()
      assert.deepStrictEqual(
        rest.receipts.map(receipt => [receipt.id, receipt.state]),
        [['route:route-1', 'reaped']],
      )
    }).pipe(Effect.scoped, Effect.provide(platformLayer)),
  )
})
