import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { MovedLiterals } from '../src/moved-literals.ts'

/** A renamed operation id or label fails the tests that spell it: in their source, a JSON file they import or their snapshot. */

const texts = new Map([
  ['a/test/own.test.ts', "expect(ids).toContain('drafts.cursor')"],
  ['a/test/data.test.ts', "import ids from '../ids.gen.json'\nexpect(all).toEqual(ids)"],
  ['a/ids.gen.json', '["drafts.cursor","drafts.list"]'],
  ['a/test/snap.test.ts', 'expect(all).toMatchSnapshot()'],
  ['a/test/__snapshots__/snap.test.ts.snap', 'exports[`all`] = `drafts.cursor`'],
  ['a/test/other.test.ts', "expect(ids).toContain('drafts.list')"],
])
const files = [...texts.keys()].filter(file => file.endsWith('.test.ts'))

const path = 'a/src/ids.ts'

const spelled = Effect.fnUntraced(function* (before: string, after: string) {
  const literals = yield* MovedLiterals.of([{ path, before, after }])

  return yield* MovedLiterals.spelledBy({ literals, files, text: file => Effect.succeed(texts.get(file) ?? '') })
})

describe('the strings a change moved', () => {
  it.effect('names the tests that spell one, through an imported JSON file and a snapshot too', () =>
    Effect.gen(function* () {
      const found = yield* spelled("op('drafts.cursor'); op('drafts.list')", "op('drafts.caret'); op('drafts.list')")
      assert.deepStrictEqual([...found.keys()].sort(), ['a/test/data.test.ts', 'a/test/own.test.ts', 'a/test/snap.test.ts'])
      assert.strictEqual(found.get('a/test/own.test.ts'), 'drafts.cursor')
    }),
  )

  it.effect('a word typeof answers tells nothing', () =>
    Effect.gen(function* () {
      const text = () => Effect.succeed("expect(typeof one).toBe('undefined'); expect(typeof two).toBe('function')")
      const literals = yield* MovedLiterals.of([{ path, before: '', after: "typeof one === 'undefined' || typeof two === 'function'" }])
      assert.deepStrictEqual([...(yield* MovedLiterals.spelledBy({ literals, files: ['a/test/own.test.ts'], text })).keys()], [])
    }),
  )

  it.effect('a string that only moved to another file, a module path and a short word tell nothing', () =>
    Effect.gen(function* () {
      assert.strictEqual(
        (yield* MovedLiterals.of([
          { path, before: "op('drafts.cursor')", after: '' },
          { path, before: '', after: "op('drafts.cursor')" },
        ])).size,
        0,
      )
      assert.strictEqual((yield* MovedLiterals.of([{ path, before: "import { a } from './a/long/path.ts'; f('read')", after: '' }])).size, 0)
      assert.strictEqual((yield* spelled("op('drafts.list')", "op('drafts.list')")).size, 0)
    }),
  )

  it.effect('a template with code in it does not turn the text between two strings into one', () =>
    Effect.gen(function* () {
      const before = 'const label = pick(`drafts.cursor`, `drafts.list`)'
      const added = ['/** `true` when that reaches `GET /health`. */', 'const unit = `${home}/unit`', before].join('\n')
      assert.deepStrictEqual([...(yield* MovedLiterals.of([{ path, before, after: added }]))], [])
      const renamed = added.replace('drafts.cursor', 'drafts.caret')
      assert.deepStrictEqual([...(yield* MovedLiterals.of([{ path, before, after: renamed }]))].sort(), ['drafts.caret', 'drafts.cursor'])
    }),
  )

  it.effect('the short word between two values tells nothing, and a data file is still searched', () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* MovedLiterals.of([{ path, before: '', after: "one + ' when ' + two" }])).size, 0)
      assert.deepStrictEqual([...(yield* MovedLiterals.of([{ path: 'a/ids.json', before: '{}', after: '{"id":"drafts.cursor"}' }]))], ['drafts.cursor'])
    }),
  )

  it.effect('the small words that join two values, and a short word with its colon, tell nothing', () =>
    Effect.gen(function* () {
      const moved = Effect.fnUntraced(function* (after: string) {
        return [...(yield* MovedLiterals.of([{ path, before: '', after }]))]
      })
      assert.deepStrictEqual(yield* moved("one + ' in the ' + two + ', its ' + three + ' and in ' + four"), [])
      assert.deepStrictEqual(yield* moved("name.startsWith('file:')"), [])
      const kept = [' refuses a ', '--not', '.git', 'not at all', 'workspace:']
      assert.deepStrictEqual(yield* moved(kept.map(text => `f('${text}')`).join('\n')), kept)
    }),
  )
})
