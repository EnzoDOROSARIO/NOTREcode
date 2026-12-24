import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Exit, FileSystem, Path } from 'effect'
import { workstreamAsksBuilt, workstreamHistory, workstreamRestore } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * A thread whose agent had finished, with nothing committed, still read "In progress" in its Workstream banner, because no
 * operation let the agent say the work was built. `workstream.asks.built` is that one write.
 */

const asks = [
  '---',
  'work: workstream',
  'id: ws102030',
  '---',
  '# Asks',
  '',
  '- [ ] Send the command to the open terminal ^aaaa0001 state:open owner:agent',
  '- [ ] Pick a layout ^bbbb0002 state:open owner:person',
  '  - question: Which layout?',
  '  - option A: Rows',
  '  - option B: Cards',
  '- [ ] Same command again ^cccc0003 state:open dupe:aaaa0001',
  '- [ ] Never mind ^dddd0004 state:declined reason:"no"',
].join('\n')

const agent: Invocation = { participant: { id: 'agent:coder', kind: 'agent' }, scope: { thread: 't1' }, correlationId: 't1' }

const withScratch = <A, E, R>(use: (scratch: { readonly root: string; readonly file: string }) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    const file = path.join(root, 'plans', 'work', 'asks.md')
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFileString(file, asks)
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db')
    return yield* use({ root, file }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('workstream.asks.built', () => {
  it.effect('an agent previews, then marks its ask built as a claim, and the history can take it back', () =>
    withScratch(({ root, file }) =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const fs = yield* FileSystem.FileSystem
        const preview = yield* kernel.invoke(workstreamAsksBuilt, { root, id: 'aaaa0001' }).pipe(withInvocation(agent))
        assert.deepStrictEqual([preview.applied, preview.ask.state], [false, 'built'])
        assert.strictEqual(yield* fs.readFileString(file), asks, 'a preview changes no file')

        const built = yield* kernel.invoke(workstreamAsksBuilt, { root, id: 'aaaa0001', apply: true }).pipe(withInvocation(agent))
        assert.deepStrictEqual([built.applied, built.ask.state, built.ask.claimed], [true, 'built', true])
        assert.strictEqual(yield* fs.readFileString(file), asks.replace('^aaaa0001 state:open', '^aaaa0001 state:built'), 'only its state changes')

        yield* kernel.invoke(workstreamAsksBuilt, { root, id: 'aaaa0001', apply: true }).pipe(withInvocation(agent))
        const history = yield* kernel.invoke(workstreamHistory, { root, item: 'aaaa0001' })
        const recorded = history.entries.filter(entry => entry.field === 'state')
        assert.deepStrictEqual(
          recorded.map(entry => [entry.before, entry.after]),
          [['open', 'built']],
          'marking it twice records one change',
        )
        yield* kernel.invoke(workstreamRestore, { root, change: recorded[0]?.id ?? '', apply: true })
        assert.strictEqual(yield* fs.readFileString(file), asks)
      }),
    ),
  )

  it.effect('refuses an undecided question, a duplicate and a declined ask, and changes no file', () =>
    withScratch(({ root, file }) =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const refusal = (id: string) =>
          Effect.exit(kernel.invoke(workstreamAsksBuilt, { root, id, apply: true }).pipe(withInvocation(agent))).pipe(
            Effect.map(exit => (Exit.isFailure(exit) ? JSON.stringify(exit) : 'accepted')),
          )
        assert.match(yield* refusal('bbbb0002'), /has not decided/u)
        assert.match(yield* refusal('cccc0003'), /duplicate of \^aaaa0001/u)
        assert.match(yield* refusal('dddd0004'), /already declined/u)
        const fs = yield* FileSystem.FileSystem
        assert.strictEqual(yield* fs.readFileString(file), asks)
      }),
    ),
  )
})
