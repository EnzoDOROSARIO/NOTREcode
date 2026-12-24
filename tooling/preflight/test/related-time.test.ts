import { assert, describe, it } from '@effect/vitest'
import { RelatedTime } from '../related-time.ts'

const slow = 'slow local 22 12 3 1.0'
const fast = 'fast local 22 10 4 4.8'
const files = (count: number) => Array.from({ length: count }, (_, at) => `plugins/x/test/t${String(at)}.test.ts`)

/** `count` related files of 3 s each; every one imports `store`, the first half `runs` too. */
const report = (count: number, hosts: string, change: { readonly bounded?: string } = {}) => {
  const names = files(count)
  return RelatedTime.report({
    selection: {
      _tag: 'Selected',
      close: Object.fromEntries(names.map(name => [name, 1])),
      why: Object.fromEntries(
        names.map((name, at) => [name, ['imports packages/store/src/index.ts', ...(at < count / 2 ? ['imports plugins/runs/src/a.ts'] : []), 'spells x']]),
      ),
      ...change,
    },
    seconds: Object.fromEntries(names.map(name => [name, 3])),
    hosts,
  })
}

describe('the time of the related tests', () => {
  it('is one line when every lander has time for them', () => {
    const lines = report(100, `${slow}\n${fast}`)
    assert.lengthOf(lines, 1)
    assert.match(lines[0] ?? '', /^related tests: 100 files, 300 recorded seconds; expected 4 min on slow, 1 min on fast, a gate stops at 10 min$/u)
  })

  it('names the lander that is too slow, and what each area of the change brings, the most first', () => {
    const [, advice = ''] = report(600, `${slow}\n${fast}`)
    assert.match(advice, /^too long for slow: /u)
    assert.match(advice, /packages\/store 1800 s, plugins\/runs 900 s$/u)
  })

  it('says unknown rather than fine without a lander or a record that carries the change', () => {
    assert.match(report(600, '# none')[0] ?? '', /unknown$/u)
    assert.match(report(600, slow, { bounded: 'the lockfile moved' }).join(), /^related tests: unknown/u)
  })
})
