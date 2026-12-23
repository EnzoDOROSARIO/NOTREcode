import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Context, Effect, Layer, Logger, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { peersAuthorize } from '../src/peer-contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ShippedFile } from '../src/sharing-contracts.ts'
import { startPair } from './harness.ts'

/**
 * The share audit trail is a security record: a write an installation cannot make must be visible (a warning in
 * `notre traces`), and it must never change the answer. A denied call stays denied however the audit write went.
 */
describe('federation audit writes', () => {
  it.live('a failed audit write warns and leaves the denied call denied', () =>
    Effect.gen(function* () {
      const { a, b, pathOf } = yield* startPair
      const bob = yield* b.participant('bob')
      // A second connection to A's own database: the audit table is gone, the way a failed migration or a full disk
      // leaves it. Real storage, a real installation, one broken table.
      const context = yield* Layer.build(SqlitePlatform.node({ filename: pathOf('a') }))
      const sql = Context.get(context, SqlClient.SqlClient)
      yield* sql`DROP TABLE share_audit`
      const logs: Array<string> = []
      const logger = Logger.make<unknown, void>(options => {
        logs.push(Array.isArray(options.message) ? options.message.map(line => String(line)).join(' ') : String(options.message))
      })
      const answer = yield* a.kernel
        .invoke(peersAuthorize, {
          operation: 'messages.send',
          input: { thread: 'local-thread', parts: [{ _tag: 'Text', text: 'hi' }] },
          participant: bob.id,
        })
        .pipe(Effect.provideService(Logger.CurrentLoggers, new Set([logger])))
      // The trap: a failed audit write never turns a denied call into an allowed one.
      assert.strictEqual(answer._tag, 'Denied')
      assert.isTrue(logs.some(line => line.startsWith('federation audit write failed')))
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )
})

/**
 * A peer ships file paths, and every write that consumes one (a shared worker's temp root, a spread's workspace) resolves
 * it against a root. The rule lives on the schema, so no consumer can forget it.
 */
describe('shipped file paths', () => {
  it.effect('decodes a workspace-relative path and refuses one that leaves the workspace', () =>
    Effect.sync(() => {
      assert.strictEqual(Schema.decodeUnknownSync(ShippedFile)({ path: 'src/a.ts', text: '' }).path, 'src/a.ts')
      for (const path of ['../x', 'src/../../x', '/etc/passwd', 'a\\..\\b', 'a\u0000b']) {
        assert.throws(() => Schema.decodeUnknownSync(ShippedFile)({ path, text: '' }))
      }
    }),
  )
})
