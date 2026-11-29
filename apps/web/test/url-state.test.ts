import { assert, describe, it } from '@effect/vitest'
import { PluginUrl } from '@maocode/web-plugin'
import { Effect, Option, Schema, Stream } from 'effect'
import { UrlSearch, type Timers } from '../src/web/url-search.ts'
import { PageUrl } from '../src/web/url-state.ts'

const stateOf = (overrides: Partial<typeof PageUrl.initial>) => ({ ...PageUrl.initial, ...overrides })

/** Every parameter a state owns, its default spelled as `null`: what a full write of that state looks like. */
const patchOf = (state: typeof PageUrl.initial) => ({
  thread: state.thread === '' ? null : state.thread,
  panel: state.panel === '' ? null : state.panel,
  view: state.view === '' ? null : state.view,
  settings: state.settings === '' ? null : state.settings,
  q: state.q === '' ? null : state.q,
  sort: state.sort === PageUrl.initial.sort ? null : state.sort,
  filter: state.filter === PageUrl.initial.filter ? null : state.filter,
  board: state.board ? '1' : null,
  boardFilter: state.boardFilter === PageUrl.initial.boardFilter ? null : state.boardFilter,
  usageBy: state.usageBy === PageUrl.initial.usageBy ? null : state.usageBy,
  usageRange: state.usageRange === PageUrl.initial.usageRange ? null : state.usageRange,
})

/** A clock a test advances by hand: the debounce's timer is the only thing that waits. */
const fakeTimers = () => {
  const pending = new Map<number, { readonly at: number; readonly run: () => void }>()
  let at = 0
  let seq = 0
  const timers: Timers<number> = {
    set: (millis, run) => {
      seq += 1
      pending.set(seq, { at: at + millis, run })
      return seq
    },
    clear: handle => {
      pending.delete(handle)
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

describe('PageUrl.changes', () => {
  it.effect('offers no Back and Forward signal where there is no history to walk', () =>
    Effect.map(Stream.runCollect(PageUrl.changes), events =>
      assert.deepStrictEqual([...events], [], 'a view subscribes unconditionally, so the guard against no window lives in PageUrl.changes alone'),
    ),
  )
})

describe('the typed URL state', () => {
  it('decodes every parameter it owns, and the new-thread page from an empty search', () => {
    assert.deepStrictEqual(PageUrl.decode(''), PageUrl.initial)
    assert.deepStrictEqual(
      PageUrl.decode('?thread=t1&panel=p2&view=usage&settings=island:health&discover=goals&pluginsQ=git&plugin=goals&q=release+notes'),
      // Spelled from the defaults, so a new parameter states its own case here instead of failing this one.
      {
        ...PageUrl.initial,
        thread: 't1',
        panel: 'p2',
        view: 'usage',
        settings: 'island:health',
        discover: 'goals',
        pluginsQ: 'git',
        plugin: 'goals',
        q: 'release notes',
      },
    )
    assert.deepStrictEqual(PageUrl.decode('?sessionQ=pnpm&session=claude%3Aabc'), {
      ...PageUrl.initial,
      sessionQ: 'pnpm',
      session: 'claude:abc',
    })
    assert.deepStrictEqual(PageUrl.decode('?sort=oldest&filter=archived&board=1&boardFilter=attention&usageBy=account&usageRange=30d'), {
      ...PageUrl.initial,
      sort: 'oldest',
      filter: 'archived',
      board: true,
      boardFilter: 'attention',
      usageBy: 'account',
      usageRange: '30d',
    })
  })

  it('falls back to the default for a value it cannot decode, instead of refusing the link', () => {
    assert.deepStrictEqual(PageUrl.decode('?sort=bogus&filter=&settings=NOT%20A%20SECTION&board=yes&usageBy=nope&usageRange=1y'), PageUrl.initial)
  })

  it('writes what differs from the default, over a search it does not own', () => {
    const state = stateOf({ thread: 't1', q: 'hello world', filter: 'unread', board: true })
    assert.strictEqual(PageUrl.patch('?as=alex&relay=1', patchOf(state)), '?as=alex&relay=1&thread=t1&q=hello+world&filter=unread&board=1')
    assert.strictEqual(PageUrl.patch('?as=alex', patchOf(PageUrl.initial)), '?as=alex', 'a default state writes nothing and drops nothing')
  })

  it('round-trips, so a reload or a shared link lands on the same place', () => {
    const state = stateOf({
      thread: 't7',
      panel: 'p4',
      view: 'settings',
      settings: 'usage',
      q: 'x',
      sort: 'title',
      filter: 'unread',
      boardFilter: 'attention',
      usageBy: 'project',
      usageRange: 'all',
    })
    assert.deepStrictEqual(PageUrl.decode(PageUrl.patch('', patchOf(state))), state)
  })

  it('patches one parameter without dropping the others or reordering them', () => {
    assert.strictEqual(PageUrl.patch('?as=alex&thread=t1', { thread: 't2', panel: 'p1' }), '?as=alex&thread=t2&panel=p1')
    assert.strictEqual(PageUrl.patch('?as=alex&thread=t1&q=notes', { thread: null, q: null }), '?as=alex')
    assert.strictEqual(PageUrl.patch('', { q: 'release notes' }), '?q=release+notes')
    assert.strictEqual(PageUrl.patch('?q=x', { q: 'x' }), '?q=x', 'an unchanged patch keeps the URL it was given')
  })

  it('spells every default as an absent parameter', () => {
    assert.deepStrictEqual(
      Object.values(patchOf(PageUrl.initial)).filter(value => value !== null),
      [],
    )
  })

  it('does nothing without an address bar, so a test or a replay page can call it', () => {
    assert.deepStrictEqual(PageUrl.read(), PageUrl.initial)
    PageUrl.write({ q: null })
  })
})

describe('the debounced search writer', () => {
  it('runs once with the last value, after the typing stops', () => {
    const clock = fakeTimers()
    const written: string[] = []
    const search = UrlSearch.debounced(300, (value: string) => written.push(value), clock.timers)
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
    const search = UrlSearch.debounced(300, (value: string) => written.push(value), clock.timers)
    search.schedule('a')
    search.cancel()
    clock.advance(400)
    assert.deepStrictEqual(written, [])
  })
})

describe('a plugin UI owns its own parameters', () => {
  const health = PluginUrl.declare({
    tab: Schema.Literals(['overview', 'usage']).pipe(Schema.withDecodingDefaultKey(Effect.succeed('overview'))),
    item: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(''))),
  })

  it('namespaces them by plugin, so two plugins and the page never collide', () => {
    assert.deepStrictEqual(PluginUrl.namesOf({ plugin: 'health', params: health }), ['p.health.tab', 'p.health.item'])
    assert.deepStrictEqual(PluginUrl.namesOf({ plugin: 'activity', params: health }), ['p.activity.tab', 'p.activity.item'])
  })

  it('carries the text of the names it declared, and the declaration decodes it', () => {
    assert.deepStrictEqual(PluginUrl.read({ plugin: 'health', params: health, search: 'p.health.tab=usage&thread=t1' }), { tab: 'usage' })
    assert.deepStrictEqual(
      PluginUrl.read({ plugin: 'health', params: health, search: 'p.other.tab=usage' }),
      {},
      'another plugin’s parameter is not this one’s',
    )
    assert.deepStrictEqual(
      Option.getOrThrow(Schema.decodeUnknownOption(health)({})),
      { tab: 'overview', item: '' },
      'an absent name decodes to its declared default',
    )
  })

  it('writes through the same patch, over the page parameters it does not own, and removes an emptied one', () => {
    assert.deepStrictEqual(PluginUrl.patch({ plugin: 'health', values: { tab: 'usage' } }), { 'p.health.tab': 'usage' })
    assert.deepStrictEqual(PluginUrl.patch({ plugin: 'health', values: { item: '' } }), { 'p.health.item': null })
    assert.strictEqual(
      PageUrl.patch('?as=alex&thread=t1', PluginUrl.patch({ plugin: 'health', values: { tab: 'usage' } })),
      '?as=alex&thread=t1&p.health.tab=usage',
    )
  })

  it('survives a page write, so the two views never drop each other', () => {
    assert.strictEqual(PageUrl.patch('?p.health.tab=usage', patchOf(stateOf({ thread: 't1' }))), '?p.health.tab=usage&thread=t1')
  })
})
