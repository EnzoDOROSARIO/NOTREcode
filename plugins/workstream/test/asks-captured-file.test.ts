import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { RuntimeLocations } from '@notrecode/runtime-contracts/profile'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Exit, FileSystem, Path } from 'effect'
import { workstreamAsksBuilt, workstreamAsksCapture, workstreamAsksExport, workstreamAsksGet, workstreamAsksList } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * One captured ask of more than 500 characters made the reader drop the whole captured asks file: no ask in it could be
 * listed or marked built, and the next capture took the file for missing and would have written an empty one over it.
 */

const planned = ['---', 'work: workstream', 'id: ws102030', '---', '# Asks', '', '- [ ] Files: reveal in Finder ^aaaa0001 state:open'].join('\n')
const short = { seq: 101, text: 'Make the terminal start faster' }
const long = { seq: 102, text: `Please look at the rail again ${'and at every row it shows '.repeat(30)}because it is not useful` }
const agent: Invocation = { participant: { id: 'agent:coder', kind: 'agent' }, scope: { thread: 't1' }, correlationId: 't1' }

const withInstallation = <A, E, R>(use: (scratch: { readonly root: string }) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'plans', 'work', 'asks.md'), planned)
    const home = yield* fs.makeTempDirectoryScoped()
    return yield* use({ root }).pipe(
      Effect.provide(SqlitePlatform.node({ filename: path.join(home, 'workstream.db') })),
      Effect.provideService(RuntimeLocations, { home, dataDir: path.join(home, 'data'), project: root }),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const refusal = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.map(Effect.exit(effect), exit => (Exit.isFailure(exit) ? JSON.stringify(exit) : 'accepted'))

describe('the captured asks file', () => {
  it.effect('a long ask hides no other: both are listed, one is marked built, and the next capture keeps every line', () =>
    withInstallation(({ root }) =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const fs = yield* FileSystem.FileSystem
        const { written } = yield* kernel.invoke(workstreamAsksCapture, { root, messages: [short, long], apply: true })
        const [first, second] = written.map(each => each.id)
        const file = written[0]?.path ?? ''
        assert.isDefined(second)

        const listed = yield* kernel.invoke(workstreamAsksList, { root })
        assert.includeMembers(
          listed.rows.map(row => row.id),
          ['aaaa0001', first ?? '', second ?? ''],
        )
        const built = yield* kernel.invoke(workstreamAsksBuilt, { root, id: first ?? '', apply: true }).pipe(withInvocation(agent))
        assert.deepStrictEqual([built.applied, built.ask.state, built.ask.path], [true, 'built', file])

        const before = yield* fs.readFileString(file)
        yield* kernel.invoke(workstreamAsksCapture, { root, messages: [{ seq: 103, text: 'Show the queue in the rail' }], apply: true })
        assert.isTrue((yield* fs.readFileString(file)).startsWith(before), 'a capture only appends')
      }),
    ),
  )

  it.effect('a captured file with a line nobody can read is never written over, and every read names that line', () =>
    withInstallation(({ root }) =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const fs = yield* FileSystem.FileSystem
        const { written } = yield* kernel.invoke(workstreamAsksCapture, { root, messages: [short], apply: true })
        const id = written[0]?.id ?? ''
        const file = written[0]?.path ?? ''
        const damaged = `${yield* fs.readFileString(file)}- [ ] Written by hand ^bbbb0002 state:nonsense\n`
        yield* fs.writeFileString(file, damaged)
        const line = new RegExp(`${file.split('/').at(-1) ?? ''}:${String(damaged.split('\n').length - 1)}`, 'u')

        assert.match(yield* refusal(kernel.invoke(workstreamAsksCapture, { root, messages: [long], apply: true })), line)
        assert.match(yield* refusal(kernel.invoke(workstreamAsksExport, { root, apply: true })), line)
        assert.match(yield* refusal(kernel.invoke(workstreamAsksGet, { root, id })), line)
        assert.strictEqual(yield* fs.readFileString(file), damaged, 'nothing is written over')

        const listed = yield* kernel.invoke(workstreamAsksList, { root })
        assert.match(listed.projects[0]?.error ?? '', line)
        assert.deepStrictEqual(
          listed.rows.map(row => row.id),
          ['aaaa0001'],
          'the plans are still listed',
        )
      }),
    ),
  )

  for (const [name, damage] of [
    ['an empty file', () => ''],
    ['a file whose front matter is gone', (text: string) => text.split('---\n').at(-1) ?? ''],
  ] as const)
    it.effect(`${name} is not a missing one: nothing writes over it, and every read says so`, () =>
      withInstallation(({ root }) =>
        Effect.gen(function* () {
          const kernel = yield* makeKernel([workstreamPlugin()])
          const fs = yield* FileSystem.FileSystem
          const { written } = yield* kernel.invoke(workstreamAsksCapture, { root, messages: [short], apply: true })
          const id = written[0]?.id ?? ''
          const file = written[0]?.path ?? ''
          const damaged = damage(yield* fs.readFileString(file))
          yield* fs.writeFileString(file, damaged)

          assert.match(yield* refusal(kernel.invoke(workstreamAsksCapture, { root, messages: [long], apply: true })), /front matter/u)
          assert.match(yield* refusal(kernel.invoke(workstreamAsksExport, { root, apply: true })), /front matter/u)
          assert.match(yield* refusal(kernel.invoke(workstreamAsksGet, { root, id })), /front matter/u)
          assert.match((yield* kernel.invoke(workstreamAsksList, { root })).projects[0]?.error ?? '', /front matter/u)
          assert.strictEqual(yield* fs.readFileString(file), damaged, 'the bytes on disk stay the same')
        }),
      ),
    )

  it.effect('a message that would not read back is refused, and the file stays as it was', () =>
    withInstallation(({ root }) =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const fs = yield* FileSystem.FileSystem
        const { written } = yield* kernel.invoke(workstreamAsksCapture, { root, messages: [short], apply: true })
        const file = written[0]?.path ?? ''
        const before = yield* fs.readFileString(file)
        const refused = yield* refusal(
          kernel.invoke(workstreamAsksCapture, { root, messages: [{ seq: 104, text: 'Why does this row say state:open' }], apply: true }),
        )
        assert.match(refused, /one state: mark/u)
        assert.strictEqual(yield* fs.readFileString(file), before)
      }),
    ),
  )
})
