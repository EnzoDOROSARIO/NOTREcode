import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel, withInvocation, type Invocation } from '@notrecode/kernel'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Effect, Exit, FileSystem, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { workstreamAsksClose, workstreamAsksDecide, workstreamAsksMerge, workstreamHistory, workstreamLink, workstreamUnlink } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * Every change a workstream operation makes is kept as history (docs/research/workstream-history-2026-12-11.md): who
 * (person or agent), when, which item and which field, old → new. A preview, a refused call and a no-op leave none.
 */

const asks = [
  '---',
  'work: workstream',
  'id: ws102030',
  '---',
  '# Asks',
  '',
  '- [ ] Files: reveal in Finder ^aaaa0001 state:answered answer:#42851 owner:agent',
  '- [ ] Diffs: flat or folder tree ^bbbb0002 state:open owner:person',
].join('\n')

const scratchRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'plans', 'work', 'asks.md'), asks)
  return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db') }
})

const asAgent = (thread: string): Invocation => ({ participant: { id: 'agent:coder', kind: 'agent' }, scope: { thread }, correlationId: thread })

const Stored = Schema.Array(
  Schema.Struct({
    item: Schema.String,
    field: Schema.String,
    before: Schema.NullOr(Schema.String),
    after: Schema.NullOr(Schema.String),
    actorKind: Schema.String,
    actorId: Schema.String,
    operation: Schema.String,
  }),
)

const stored = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`SELECT item, field, before, after, actor_kind AS "actorKind", actor_id AS "actorId", operation FROM workstream_history ORDER BY seq`
  return (yield* Schema.decodeUnknownEffect(Stored)(rows)).map(
    row => `${row.actorKind}:${row.actorId} ${row.operation} ${row.item}.${row.field} ${row.before} → ${row.after}`,
  )
})

describe('workstream history', () => {
  it.effect('records each applied change with who, the field and old → new; previews, refusals and no-ops record nothing', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const close = { root: scratch.root, id: 'aaaa0001', state: 'closed-by-owner' as const, words: 'yes', answer: '#42852', by: 'owner' as const }
        yield* kernel.invoke(workstreamAsksClose, close)
        const refused = yield* Effect.exit(kernel.invoke(workstreamAsksClose, { ...close, apply: true }).pipe(withInvocation(asAgent('t1'))))
        assert.isTrue(Exit.isFailure(refused))
        const undecided = yield* Effect.exit(kernel.invoke(workstreamAsksDecide, { root: scratch.root, id: 'bbbb0002', by: 'owner', apply: true }))
        assert.isTrue(Exit.isFailure(undecided))
        assert.deepStrictEqual(yield* stored, [], 'a preview or a refused call records nothing')

        yield* kernel.invoke(workstreamAsksClose, { ...close, apply: true })
        yield* kernel.invoke(workstreamLink, { threadId: 't1', root: scratch.root, nodes: ['bbbb0002'] }).pipe(withInvocation(asAgent('t1')))
        yield* kernel.invoke(workstreamLink, { threadId: 't1', root: scratch.root, nodes: ['bbbb0002'] }).pipe(withInvocation(asAgent('t1')))
        yield* kernel.invoke(workstreamUnlink, { threadId: 't1', nodes: ['bbbb0002', 'aaaa0001'] })
        yield* kernel.invoke(workstreamAsksMerge, { root: scratch.root, id: 'bbbb0002', into: 'aaaa0001', apply: true })
        assert.deepStrictEqual(yield* stored, [
          'human:local workstream.asks.close aaaa0001.state answered → closed-by-owner',
          'human:local workstream.asks.close aaaa0001.answer #42851 → #42852',
          'human:local workstream.asks.close aaaa0001.reason null → yes',
          'agent:agent:coder workstream.link bbbb0002.thread null → t1',
          'human:local workstream.unlink bbbb0002.thread t1 → null',
          'human:local workstream.asks.merge bbbb0002.dupe null → aaaa0001',
        ])

        const line = (entry: {
          readonly actor: { readonly id: string }
          readonly item: string
          readonly field: string
          readonly before: string | null
          readonly after: string | null
        }) => `${entry.actor.id} ${entry.item}.${entry.field} ${entry.before} → ${entry.after}`
        const all = yield* kernel.invoke(workstreamHistory, { root: scratch.root })
        assert.deepStrictEqual(all.entries.map(line).slice(0, 2), ['local bbbb0002.dupe null → aaaa0001', 'local bbbb0002.thread t1 → null'], 'newest first')
        assert.isTrue(all.entries.every(entry => entry.source === 'operation' && entry.commit === null))
        const ofItem = yield* kernel.invoke(workstreamHistory, { root: scratch.root, item: 'bbbb0002' })
        assert.deepStrictEqual(ofItem.entries.map(line), [
          'local bbbb0002.dupe null → aaaa0001',
          'local bbbb0002.thread t1 → null',
          'agent:coder bbbb0002.thread null → t1',
        ])
        const byAgent = yield* kernel.invoke(workstreamHistory, { root: scratch.root, actor: 'agent:coder' })
        assert.deepStrictEqual(byAgent.entries.map(line), ['agent:coder bbbb0002.thread null → t1'])
        assert.strictEqual(byAgent.entries[0]?.actor.kind, 'agent')
        assert.strictEqual(byAgent.entries[0]?.thread, 't1')
        const later = yield* kernel.invoke(workstreamHistory, { root: scratch.root, since: (all.entries[0]?.at ?? 0) + 1 })
        assert.deepStrictEqual(later.entries, [], 'since drops what came before it')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
