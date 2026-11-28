import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { debounced, decode, decodeUrl, encode, initial, patch, patchOf, read, save, write, type Timers } from '../src/web/url-state.ts'

const stateOf = (overrides: Partial<typeof initial>) => ({ ...initial, ...overrides })

/** A clock a test advances by hand: the debounce's timer is the only thing that waits. */
const fakeTimers = () => {
  const pending = new Map<number, { readonly at: number; readonly run: () => void }>()
  let at = 0
  let seq = 0
  const timers: Timers = {
    set: (millis, run) => {
      seq += 1
      pending.set(seq, { at: at + millis, run })
      return seq
    },
    clear: handle => {
      pending.delete(handle as number)
    },
  }
  return {
    timers,
    advance: (millis: number) => {
      at += millis
      for (const [id, entry] of [...pending].sort((left, right) => left[1].at - right[1].at)) {
        if (entry.at > at) continue
        pending.delete(id)
        entry.run()
      }
    },
  }
}

describe('the typed URL state', () => {
  it('decodes every parameter it owns, and the new-thread page from an empty search', () => {
    assert.deepStrictEqual(decode(''), initial)
    assert.deepStrictEqual(decode('?thread=t1&panel=p2&settings=island:health&q=release+notes&sort=oldest&filter=archived&board=1&boardFilter=attention'), {
      thread: 't1',
      panel: 'p2',
      settings: 'island:health',
      q: 'release notes',
      sort: 'oldest',
      filter: 'archived',
      board: true,
      boardFilter: 'attention',
    })
  })

  it('falls back to the default for a value it cannot decode, instead of refusing the link', () => {
    assert.deepStrictEqual(decode('?sort=bogus&filter=&settings=NOT%20A%20SECTION&board=yes'), initial)
  })

  it('encodes what differs from the default, over a search it does not own', () => {
    const state = stateOf({ thread: 't1', q: 'hello world', filter: 'unread', board: true })
    assert.strictEqual(encode(state, '?as=alex&relay=1'), '?as=alex&relay=1&thread=t1&q=hello+world&filter=unread&board=1')
    assert.strictEqual(encode(initial, '?as=alex'), '?as=alex', 'a default state writes nothing and drops nothing')
  })

  it('round-trips, so a reload or a shared link lands on the same place', () => {
    const state = stateOf({ thread: 't7', panel: 'p4', settings: 'usage', q: 'x', sort: 'title', filter: 'unread', boardFilter: 'attention' })
    assert.deepStrictEqual(decode(encode(state)), state)
  })

  it('patches one parameter without dropping the others or reordering them', () => {
    assert.strictEqual(patch('?as=alex&thread=t1', { thread: 't2', panel: 'p1' }), '?as=alex&thread=t2&panel=p1')
    assert.strictEqual(patch('?as=alex&thread=t1&q=notes', { thread: null, q: null }), '?as=alex')
    assert.strictEqual(patch('', { q: 'release notes' }), '?q=release+notes')
    assert.strictEqual(patch('?q=x', { q: 'x' }), '?q=x', 'an unchanged patch keeps the URL it was given')
  })

  it('spells every default as an absent parameter', () => {
    assert.deepStrictEqual(Object.values(patchOf(initial)).filter(value => value !== null), [])
  })

  it('reads the page it was handed by Foldkit routing, whose search has no `?`', () => {
    const url = { protocol: 'http:', host: '127.0.0.1', port: Option.none(), pathname: '/', search: Option.some('thread=t1&settings=plugins'), hash: Option.none() }
    assert.deepStrictEqual(decodeUrl(url), stateOf({ thread: 't1', settings: 'plugins' }))
    assert.deepStrictEqual(decodeUrl({ ...url, search: Option.none() }), initial)
  })

  it('does nothing without an address bar, so a test or a replay page can call it', () => {
    assert.deepStrictEqual(read(), initial)
    save(stateOf({ thread: 't1' }), 'push')
    write({ q: null })
  })
})

describe('the debounced search writer', () => {
  it('runs once with the last value, after the typing stops', () => {
    const clock = fakeTimers()
    const written: string[] = []
    const search = debounced(300, (value: string) => written.push(value), clock.timers)
    search.schedule('a')
    clock.advance(100)
    search.schedule('ab')
    clock.advance(100)
    search.schedule('abc')
    clock.advance(299)
    assert.deepStrictEqual(written, [])
    clock.advance(1)
    assert.deepStrictEqual(written, ['abc'])
  })

  it('cancels the run it replaced, so a closed list writes nothing', () => {
    const clock = fakeTimers()
    const written: string[] = []
    const search = debounced(300, (value: string) => written.push(value), clock.timers)
    search.schedule('a')
    search.cancel()
    clock.advance(400)
    assert.deepStrictEqual(written, [])
  })

})
