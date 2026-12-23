import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { contentHash, makeReadLedger } from '../src/read-ledger.ts'
import { makeReadReceiptStore } from '../src/read-receipts-store.ts'
import { agentIn } from './harness.ts'

const thread = agentIn('thread-a')

/**
 * Two ledgers over one receipt store are two processes on one installation: the REPL that showed a call, and the
 * `notre runs approve` that resumed the same thread elsewhere and wrote the file. The REPL still holds the receipt of
 * the version it read; the store holds the one the other process recorded after its write.
 */
const twoProcesses = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'read-ledger-' })
  const file = path.join(root, 'notes.txt')
  const store = yield* makeReadReceiptStore(yield* SqlClient.SqlClient)
  const here = makeReadLedger({ store })
  const elsewhere = makeReadLedger({ store })
  yield* fs.writeFileString(file, 'hello world\n')
  yield* here.record(file, yield* fs.stat(file), yield* contentHash(yield* fs.readFile(file))).pipe(withInvocation(thread))
  yield* fs.writeFileString(file, 'goodbye world\n')
  const written = yield* fs.stat(file)
  const sha256 = yield* contentHash(yield* fs.readFile(file))
  yield* elsewhere.record(file, written, sha256).pipe(withInvocation(thread))

  return { here, file, written, sha256 }
})

/** One in-memory database per case, open until the case ends. */
const live = (name: string, test: Effect.Effect<void, unknown, FileSystem.FileSystem | Path.Path | SqlClient.SqlClient | Scope.Scope>) =>
  it.live(name, () => test.pipe(Effect.scoped, Effect.provide([NodeServices.layer, SqlitePlatform.node({ filename: ':memory:' })])))

describe('read receipts across processes', () => {
  live(
    'a write another process recorded lets this process write the same file',
    Effect.gen(function* () {
      const { here, file, written, sha256 } = yield* twoProcesses
      assert.isUndefined(yield* here.check(file, written, sha256).pipe(withInvocation(thread)))
    }),
  )

  live(
    'the snapshot reports the receipt another process recorded, not the stale one this process kept',
    Effect.gen(function* () {
      const { here, file, written, sha256 } = yield* twoProcesses
      const receipt = new Map(yield* here.snapshot('thread-a')).get(file)
      assert.isTrue(receipt !== undefined && here.sameVersion(receipt, here.versionOf(written, sha256)), 'the newer stored receipt wins')
    }),
  )
})
