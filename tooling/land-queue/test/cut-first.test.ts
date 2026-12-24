import { assert, describe, it } from '@effect/vitest'
import { CutFirst } from '../cut-first.ts'

const log = [
  '\0ccc\tfix(web): the newest landing\n\napps/web/src/view.ts\n',
  '\0bbb\tfeat(chat): hands go to serve\n\nplugins/chat/src/hands.ts\nplugins/chat/src/serve.ts\n',
  '\0aaa\tfix(chat): one line\n\nplugins/chat/src/hands.ts\nplugins/chat/test/own.test.ts\n',
].join('')
const landings = CutFirst.landings(log)
const why = {
  'x.test.ts': ['imports plugins/chat/src/hands.ts', 'traced plugins/chat/src/serve.ts'],
  'tie.test.ts': ["runner-input 'plugins/chat/src/hands.ts', other.ts"],
  'plugins/chat/test/own.test.ts': ['imports plugins/chat/src/hands.ts'],
  'guard.test.ts': ['tree-guard'],
}
const likely = (file: string) => CutFirst.likely({ file, why, landings })?.sha

describe('cut first', () => {
  it('names the landing that touched the most of what the test was picked for', () => {
    assert.strictEqual(likely('x.test.ts'), 'bbb')
    assert.strictEqual(CutFirst.likely({ file: 'x.test.ts', why, landings })?.title, 'feat(chat): hands go to serve')
  })

  it('takes the newest of equals, and the one that changed the test itself before it', () => {
    assert.strictEqual(likely('tie.test.ts'), 'bbb')
    assert.strictEqual(likely('plugins/chat/test/own.test.ts'), 'aaa')
  })

  it('names none when no landing touched a reason', () => {
    assert.strictEqual(likely('guard.test.ts'), undefined)
    assert.strictEqual(likely('unknown.test.ts'), undefined)
    assert.strictEqual(CutFirst.likely({ file: 'x.test.ts', why: undefined, landings }), undefined)
  })

  it('spends the round on what a gate cut first, once each, and leaves the rest of it to the selector', () => {
    const results = JSON.stringify({ projects: { unit: { files: { 'a.test.ts': { duration: 9000 }, 'long.test.ts': { duration: 95_000 } } } } })
    assert.deepStrictEqual(CutFirst.within({ cut: ['a.test.ts', 'new.test.ts', 'a.test.ts'], results, seconds: 100 }), {
      files: ['a.test.ts', 'new.test.ts'],
      left: 86,
    })
    assert.deepStrictEqual(CutFirst.within({ cut: ['a.test.ts', 'long.test.ts', 'new.test.ts'], results, seconds: 100 }).files, ['a.test.ts', 'new.test.ts'])
    assert.deepStrictEqual(CutFirst.within({ cut: ['a.test.ts'], results: 'none', seconds: 3 }), { files: [], left: 3 })
    assert.deepStrictEqual(CutFirst.within({ cut: [], results: '', seconds: 1200 }), { files: [], left: 1200 })
  })

  it('reads a selection, and nothing from an answer that is none', () => {
    const answer = { _tag: 'Selected', files: ['x.test.ts'], why, estimate: { seconds: 3 } }
    assert.deepStrictEqual(CutFirst.selection(`prepared\n${CutFirst.mark}${JSON.stringify(answer)}\n`)?.files, ['x.test.ts'])
    for (const text of ['', CutFirst.mark, `${CutFirst.mark}test-select: failed`, `${CutFirst.mark}{"_tag":"Full","reason":"no-record","paths":[]}`])
      assert.strictEqual(CutFirst.selection(text), undefined)
  })
})
