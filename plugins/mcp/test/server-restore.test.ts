import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { mcpServersAdd, mcpServersConfig, mcpServersDisable, mcpServersList, mcpServersRemove, mcpServersRestore } from '../src/contracts/servers.ts'
import { mcpPlugin } from '../src/index.ts'
import { services } from './harness.ts'

/**
 * A change saved with `keep` (a pack's) keeps the settings it replaced, and `mcp.servers.restore` puts them back: a preview
 * names the settings that change, never a value; a server changed since is refused; the kept copy goes once it is restored
 * or the server is removed; the switch stays as the person left it. Addresses nothing listens on, so no process starts.
 */

const mine = {
  name: 'docs',
  transport: { _tag: 'Http' as const, url: 'http://127.0.0.1:9/mine', headers: { Authorization: 'Bearer sample-token-mine' } },
  tools: ['mine-tool'],
  subscribe: ['notes://mine'],
}
const packs = (path: string) => ({ name: 'docs', transport: { _tag: 'Http' as const, url: `http://127.0.0.1:9/${path}` }, tools: ['pack-tool'] })

const keptRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<{ readonly name: string }>`SELECT name FROM mcp_server_kept`
})
const storedConfig = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ readonly config: string }>`SELECT config FROM mcp_servers WHERE name = 'docs'`

  return rows.map(row => Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(row.config))
})
const revisionOf = (kernel: Effect.Success<ReturnType<typeof kernelOf>>) =>
  Effect.map(kernel.invoke(mcpServersConfig, { name: 'docs', includeRevision: true }), rows => rows[0]?.revision ?? '')

const kernelOf = () => makeKernel([mcpPlugin({ connectTimeout: '1 second' })])

describe('kept MCP server settings', () => {
  it.live('puts back every setting a kept change replaced, after a preview that names them without values, and leaves the server off', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelOf()
        yield* kernel.invoke(mcpServersAdd, { server: mine })
        yield* kernel.invoke(mcpServersDisable, { name: 'docs' })
        yield* kernel.invoke(mcpServersAdd, { server: packs('one'), replace: true, expectedRevision: yield* revisionOf(kernel), keep: true })
        // A second kept change carries the first one's copy on: a restore goes back to the settings before both.
        yield* kernel.invoke(mcpServersAdd, { server: packs('two'), replace: true, expectedRevision: yield* revisionOf(kernel), keep: true })

        const preview = yield* kernel.invoke(mcpServersRestore, { name: 'docs' })
        assert.deepStrictEqual(preview, { name: 'docs', restored: false, changes: ['headers.Authorization', 'subscribe', 'tools', 'url'] })
        assert.deepStrictEqual(yield* storedConfig, [packs('two')], 'a preview changes nothing')

        const restored = yield* kernel.invoke(mcpServersRestore, { name: 'docs', confirm: true })
        assert.isTrue(restored.restored)
        assert.notInclude(JSON.stringify([preview, restored]), 'sample-token-mine')
        assert.notInclude(JSON.stringify([preview, restored]), 'mine-tool')
        assert.deepStrictEqual(yield* storedConfig, [mine])
        assert.deepStrictEqual(yield* keptRows, [], 'the kept copy goes once it is back')
        assert.deepStrictEqual(
          (yield* kernel.invoke(mcpServersList, {})).map(server => [server.name, server.enabled]),
          [['docs', false]],
        )

        const again = yield* Effect.flip(kernel.invoke(mcpServersRestore, { name: 'docs' }))
        assert.strictEqual(again._tag, 'McpServerNotFound')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('refuses to put settings back over a change made after the kept one, and says what to do next', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelOf()
        yield* kernel.invoke(mcpServersAdd, { server: mine })
        yield* kernel.invoke(mcpServersAdd, { server: packs('one'), replace: true, expectedRevision: yield* revisionOf(kernel), keep: true })
        yield* kernel.invoke(mcpServersAdd, { server: packs('later'), replace: true })

        for (const confirm of [undefined, true] as const) {
          const refused = yield* Effect.flip(kernel.invoke(mcpServersRestore, confirm === undefined ? { name: 'docs' } : { name: 'docs', confirm }))
          assert.strictEqual(refused._tag, 'McpServerConflict')
          assert.include(refused.message, 'changed after')
          assert.include(refused.hint ?? '', 'notre mcp remove docs')
        }
        assert.deepStrictEqual(yield* storedConfig, [packs('later')])
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('keeps nothing for a change saved without keep, and drops the kept copy when the server is removed', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelOf()
        yield* kernel.invoke(mcpServersAdd, { server: mine })
        yield* kernel.invoke(mcpServersAdd, { server: packs('one'), replace: true })
        assert.deepStrictEqual(yield* keptRows, [])
        assert.strictEqual((yield* Effect.flip(kernel.invoke(mcpServersRestore, { name: 'docs' })))._tag, 'McpServerNotFound')

        yield* kernel.invoke(mcpServersAdd, { server: packs('two'), replace: true, expectedRevision: yield* revisionOf(kernel), keep: true })
        assert.deepStrictEqual(yield* keptRows, [{ name: 'docs' }])
        yield* kernel.invoke(mcpServersRemove, { name: 'docs', confirm: true })
        assert.deepStrictEqual(yield* keptRows, [])
      }),
    ).pipe(Effect.provide(services())),
  )
})
