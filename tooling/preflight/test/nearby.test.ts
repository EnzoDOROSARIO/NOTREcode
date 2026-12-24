import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { NearbyTests } from '../nearby.ts'

/** The unit files the small check picks, over a tree given as file → text. */
const pick = (input: { readonly tree: Readonly<Record<string, string>>; readonly changed: ReadonlyArray<string>; readonly deleted?: ReadonlyArray<string> }) =>
  NearbyTests.of({
    changed: input.changed,
    deleted: input.deleted ?? [],
    tracked: Object.keys(input.tree),
    text: file => Effect.succeed(input.tree[file] ?? ''),
  })

const imports = (...modules: ReadonlyArray<string>) => modules.map(name => `import { it } from '../src/${name}.ts'`).join('\n')

describe('the unit files of the small check', () => {
  it.effect('are the touched ones, then the namesake of a changed file, then the ones that import most of what changed', () =>
    Effect.gen(function* () {
      const tree = {
        'plugins/x/src/board.ts': '',
        'plugins/x/src/lane.ts': '',
        'plugins/x/test/a-lane.test.ts': imports('lane'),
        'plugins/x/test/both.test.ts': imports('lane', 'board'),
        'plugins/x/test/board.test.ts': '',
        'plugins/x/test/far.test.ts': imports('other', 'keyboard'),
        'plugins/x/test/touched.test.ts': '',
        'plugins/y/test/lane.test.ts': imports('lane'),
      }
      const near = yield* pick({ tree, changed: ['plugins/x/src/board.ts', 'plugins/x/src/lane.ts', 'plugins/x/test/touched.test.ts'] })
      assert.deepStrictEqual(near, {
        run: ['touched', 'board', 'both', 'a-lane'].map(name => `plugins/x/test/${name}.test.ts`),
        left: [],
      })
    }),
  )

  it.effect('are ten at most, and the rest and a touched system test are named', () =>
    Effect.gen(function* () {
      const beside = Array.from({ length: 12 }, (_, at) => `plugins/x/test/t${String(at + 10)}.test.ts`)
      const system = 'plugins/x/test/served.system.test.ts'
      const tree = { 'plugins/x/src/a.ts': '', [system]: '', ...Object.fromEntries(beside.map(file => [file, imports('a')])) }
      const near = yield* pick({ tree, changed: ['plugins/x/src/a.ts', system] })
      assert.deepStrictEqual(near.run, beside.slice(0, NearbyTests.mostFiles))
      assert.deepStrictEqual(near.left, [system, ...beside.slice(NearbyTests.mostFiles)])
    }),
  )

  it.effect('are none for a deleted test, and for a change nothing stands beside', () =>
    Effect.gen(function* () {
      const gone = 'plugins/x/test/gone.test.ts'
      const near = yield* pick({ tree: { 'plans/README.md': '' }, changed: [gone, 'plans/README.md'], deleted: [gone] })
      assert.deepStrictEqual(near, { run: [], left: [] })
    }),
  )
})
