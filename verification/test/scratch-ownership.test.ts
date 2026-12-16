import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { makeOwners } from '@notrecode/leftovers'
import { Effect, FileSystem, Path } from 'effect'
import { Scratch } from '../src/scratch/instance.ts'

/**
 * A scratch instance is a temporary home plus a detached dev process: when the run that started it dies (a killed shell,
 * a crashed verifier), nothing names the directory any more unless the start recorded it. These prove the record the
 * verifier writes and the one teardown drops, on a temporary ledger instead of the installation's.
 */
describe('scratch ownership', () => {
  it.effect('records the scratch home with its marker, and teardown drops the record', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const host = yield* Host
      const root = yield* fs.makeTempDirectory({ prefix: 'notrecode-owner-test-' })
      yield* Effect.ensuring(
        Effect.gen(function* () {
          const home = path.join(root, 'home')
          const scratch = path.join(root, 'scratch')
          yield* fs.makeDirectory(scratch, { recursive: true })
          const id = Scratch.scratchOwnershipId(scratch)

          yield* Scratch.recordOwnership({ dir: scratch, devPid: 4321, home })

          const owners = makeOwners({ fs, path, home })
          const records = yield* owners.list
          assert.deepStrictEqual(
            records.map(record => record.id),
            [id],
          )
          assert.deepStrictEqual(
            { kind: records[0]?.kind, path: records[0]?.path, pid: records[0]?.pid, test: records[0]?.owner.test, by: records[0]?.owner.pid },
            { kind: 'scratch', path: scratch, pid: null, test: true, by: host.pid },
            'the record names the folder, no pid, and the verifier as the owner a leftover can outlive',
          )
          assert.strictEqual(records[0]?.processGroup, 4321, 'the dev process group keeps the folder while it runs')
          const marker = yield* fs.readFileString(Scratch.scratchMarkerFile(scratch))
          assert.strictEqual(marker, `${id}\n`, 'the marker names the record, so only this folder can be deleted for it')

          yield* Scratch.disown(scratch, home)
          assert.deepStrictEqual(yield* owners.list, [], 'a teardown that took the instance down leaves no row behind')
        }),
        fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore),
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect("started inside a thread's turn, the record names that thread as the owner", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const host = yield* Host
      const root = yield* fs.makeTempDirectory({ prefix: 'notrecode-owner-test-' })
      yield* Effect.ensuring(
        Effect.gen(function* () {
          const home = path.join(root, 'home')
          const scratch = path.join(root, 'scratch')
          yield* fs.makeDirectory(scratch, { recursive: true })
          const inThread = { ...host, pid: host.pid, env: Effect.succeed({ NOTRE_THREAD_ID: 'thread-1' }) }

          yield* Scratch.recordOwnership({ dir: scratch, devPid: 4321, home }).pipe(Effect.provideService(Host, inThread))

          const records = yield* makeOwners({ fs, path, home }).list
          assert.strictEqual(records[0]?.owner.thread, 'thread-1', 'the scratch home goes with the thread once that thread is archived')
        }),
        fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore),
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
