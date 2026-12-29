import { assert, describe, it } from '@effect/vitest'
import type { HeldAnswer } from '@notrecode/transport/conditional-reads'
import { afterEach, beforeEach, vi } from 'vitest'
import { TabAnswers, tabAnswersMax } from '../src/web/tab-answers.ts'

const answer = (key: string, characters = 1): HeldAnswer => [key, { etag: `etag-${key}`, value: 'x'.repeat(characters) }]
const keys = (answers: ReadonlyArray<HeldAnswer>) => answers.map(([key]) => key)

describe('answers a tab keeps across a reload', () => {
  const items = new Map<string, string>()
  beforeEach(() => {
    items.clear()
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('the next page takes them once, in the order they were held', () => {
    TabAnswers.keep({ server: 'a', answers: [answer('old'), answer('new')] })
    assert.deepStrictEqual(TabAnswers.take('a'), [answer('old'), answer('new')])
    assert.deepStrictEqual(TabAnswers.take('a'), [])
  })

  it('a page of another server reads none of them, and they are gone', () => {
    TabAnswers.keep({ server: 'a', answers: [answer('one')] })
    assert.deepStrictEqual(TabAnswers.take('b'), [])
    assert.strictEqual(items.size, 0)
  })

  it('the newest that fit are kept, and one too large on its own is left out', () => {
    const half = Math.floor(tabAnswersMax / 2)
    TabAnswers.keep({ server: 'a', answers: [answer('oldest', half), answer('older', half - 200), answer('huge', tabAnswersMax), answer('newest', 100)] })
    assert.deepStrictEqual(keys(TabAnswers.take('a')), ['older', 'newest'])
  })

  it('nothing to keep, or a sign-out, leaves nothing in the tab', () => {
    TabAnswers.keep({ server: 'a', answers: [answer('one')] })
    TabAnswers.keep({ server: 'a', answers: [] })
    assert.strictEqual(items.size, 0)
    TabAnswers.keep({ server: 'a', answers: [answer('one')] })
    TabAnswers.clear()
    assert.strictEqual(items.size, 0)
  })

  it('a damaged entry, or a browser that refuses storage, reads as nothing', () => {
    items.set('notrecode.tab-answers', '{"server":"a"')
    assert.deepStrictEqual(TabAnswers.take('a'), [])
    vi.stubGlobal('sessionStorage', undefined)
    TabAnswers.keep({ server: 'a', answers: [answer('one')] })
    assert.deepStrictEqual(TabAnswers.take('a'), [])
  })
})
