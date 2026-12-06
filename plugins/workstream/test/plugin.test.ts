import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { contribute, definePlugin, type Invocation, makeKernel, withInvocation } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { uiContextCards } from '@maocode/runtime-contracts/ui'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, Exit, FileSystem, Path } from 'effect'
import { TestClock } from 'effect/testing'
import { workstreamLink, workstreamThread, workstreamUnlink } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * A thread works on several workstreams, phases, plans and items at once (owner follow-up 2026-12-07): the links are
 * rows, each node is resolved in the repository's work files when it is linked, and the thread's context column shows
 * them as a card declared as data.
 */

const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const inThread = (thread: string): Invocation => ({ participant: { id: 'agent:coder', kind: 'agent' }, scope: { thread }, correlationId: thread })

const scratchRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
  const write = (name: string, lines: ReadonlyArray<string>) => fs.writeFileString(path.join(root, 'plans', 'work', name), lines.join('\n'))
  yield* write('web.md', ['---', 'work: workstream', 'id: ws000001', '---', '# Web parity'])
  yield* write('web-1.md', ['---', 'work: phase', 'id: ph000001', 'workstream: ws000001', '---', '# Phase 1'])
  yield* write('web-2.md', ['---', 'work: phase', 'id: ph000002', 'workstream: ws000001', '---', '# Phase 2'])
  yield* write('files.md', [
    '---',
    'work: plan',
    'id: pn000001',
    'workstream: ws000001',
    'phases: [ph000001, ph000002]',
    '---',
    '# Files panel',
    '- [ ] Highlight ^aaaa0001',
  ])
  yield* write('terminal.md', ['---', 'work: plan', 'id: pn000002', 'workstream: ws000001', '---', '# Terminal'])
  return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db') }
})

describe('workstream thread links', () => {
  it.effect('links a thread to two plans, two phases and an item, shows them as a card, and unlinks one', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([exposureBase, layoutPlugin(), workstreamPlugin()])
        assert.deepStrictEqual(yield* kernel.invoke(uiContextCards, { threadId: 't1' }), [], 'no links: no card')
        yield* TestClock.setTime(1_000)
        const linked = yield* kernel
          .invoke(workstreamLink, { root: scratch.root, nodes: ['pn000001', 'pn000002', 'ph000001', 'ph000002', 'aaaa0001'] })
          .pipe(withInvocation(inThread('t1')))
        assert.deepStrictEqual(
          linked.nodes.map(node => [node.id, node.kind, node.title, node.path]),
          [
            ['pn000001', 'plan', 'Files panel', 'plans/work/files.md'],
            ['pn000002', 'plan', 'Terminal', 'plans/work/terminal.md'],
            ['ph000001', 'phase', 'Phase 1', 'plans/work/web-1.md'],
            ['ph000002', 'phase', 'Phase 2', 'plans/work/web-2.md'],
            ['aaaa0001', 'item', 'Highlight', 'plans/work/files.md'],
          ],
        )
        yield* TestClock.setTime(2_000)
        const again = yield* kernel.invoke(workstreamLink, { threadId: 't1', root: scratch.root, nodes: ['pn000001'] })
        assert.strictEqual(again.nodes[0]?.linkedAt, 1_000, 'a node already linked keeps its first time')

        const [card] = yield* kernel.invoke(uiContextCards, { threadId: 't1' })
        assert.strictEqual(card?.id, 'workstream.work')
        assert.strictEqual(card?.summary, '5 linked')
        assert.deepStrictEqual(
          card?.rows.slice(0, 2).map(row => [row.label, row.detail]),
          [
            ['Files panel', 'plan'],
            ['Terminal', 'plan'],
          ],
        )

        const after = yield* kernel.invoke(workstreamUnlink, { threadId: 't1', nodes: ['pn000002', 'zzzz0009'] })
        assert.deepStrictEqual(
          after.nodes.map(node => node.id),
          ['pn000001', 'ph000001', 'ph000002', 'aaaa0001'],
        )
        assert.deepStrictEqual((yield* kernel.invoke(workstreamThread, { threadId: 't2' })).nodes, [], 'threads keep their own links')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses an id no work file holds, and a call with no thread, naming the next step', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([exposureBase, layoutPlugin(), workstreamPlugin()])
        const unknown = yield* Effect.exit(kernel.invoke(workstreamLink, { threadId: 't1', root: scratch.root, nodes: ['pn000001', 'zzzz0009'] }))
        assert.isTrue(Exit.isFailure(unknown))
        assert.match(JSON.stringify(unknown), /zzzz0009/u)
        assert.deepStrictEqual((yield* kernel.invoke(workstreamThread, { threadId: 't1' })).nodes, [], 'a refused link writes nothing')
        const noThread = yield* Effect.exit(kernel.invoke(workstreamThread, {}))
        assert.match(JSON.stringify(noThread), /--thread/u)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
