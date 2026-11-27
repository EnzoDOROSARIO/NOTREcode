import { assert, describe, it } from '@effect/vitest'
import type { Layout, LayoutDocument } from '@maocode/docklayout'
import { applyThreadUrl, threadUrlPatch } from '../src/web/layout-url.ts'
import { PageUrl } from '../src/web/ui/url.ts'

const base: Layout = {
  root: { _tag: 'Leaf', group: 'g1' },
  groups: { g1: { id: 'g1', panels: ['p1', 'p2'], active: 'p1' } },
  panels: {
    p1: { id: 'p1', kind: 'thread', params: { threadId: '' } },
    p2: { id: 'p2', kind: 'usage', params: {} },
  },
  floating: [],
  active: 'g1',
  maximized: null,
  seq: 3,
}

const documentOf = (layout: Layout): LayoutDocument => ({ version: 2, layout, states: {} })

describe('the thread in the URL', () => {
  it('opens the thread a shared link names, or focuses the tab it is already in', () => {
    const opened = applyThreadUrl(documentOf(base), '?thread=t1')
    const panel = Object.values(opened.layout.panels).find(candidate => candidate.params['threadId'] === 't1')
    assert.isDefined(panel, 'a thread named by the URL is opened')
    assert.strictEqual(opened.layout.groups['g1']?.active, panel?.id, 'and shown in the focused group')
    assert.strictEqual(opened.layout.seq, 4, 'the minted id comes from the layout sequence')

    const elsewhere: Layout = {
      ...base,
      groups: { ...base.groups, g2: { id: 'g2', panels: ['p4'], active: 'p4' } },
      panels: { ...base.panels, p4: { id: 'p4', kind: 'thread', params: { threadId: 't9' } } },
      docks: { left: { group: 'g2', collapsed: false, width: 280 }, right: { group: null, collapsed: false, width: 320 } },
    }
    const focused = applyThreadUrl(documentOf(elsewhere), '?thread=t9')
    assert.strictEqual(focused.layout.active, 'g2', 'a thread already open in a dock is focused, not duplicated')
    assert.strictEqual(Object.keys(focused.layout.panels).length, Object.keys(elsewhere.panels).length)
  })

  it('focuses the panel a link names and leaves the layout alone without a thread or panel', () => {
    const focused = applyThreadUrl(documentOf(base), '?panel=p2')
    assert.strictEqual(focused.layout.groups['g1']?.active, 'p2')
    const untouched = documentOf(base)
    assert.strictEqual(applyThreadUrl(untouched, '?q=hello'), untouched, 'an unrelated query changes nothing')
    assert.strictEqual(applyThreadUrl(untouched, '').layout.panels['p1']?.params['threadId'], '')
  })

  it('writes the focused thread and panel, and drops the thread on the new-thread page', () => {
    const document = documentOf(base)
    assert.deepStrictEqual(threadUrlPatch(document), { thread: null, panel: 'p1' }, 'the new-thread page has no thread to share')
    const shown = applyThreadUrl(document, '?thread=t1')
    const id = Object.values(shown.layout.panels).find(candidate => candidate.params['threadId'] === 't1')?.id
    assert.isDefined(id)
    assert.deepStrictEqual(threadUrlPatch(shown), { thread: 't1', panel: id ?? '' })
  })
})

describe('url parameters', () => {
  it('sets and removes one parameter, keeping the others and their order', () => {
    assert.strictEqual(PageUrl.withParams('?as=alex&thread=t1', { thread: 't2', panel: 'p1' }), '?as=alex&thread=t2&panel=p1')
    assert.strictEqual(PageUrl.withParams('?as=alex&thread=t1&q=notes', { thread: null, q: null }), '?as=alex')
    assert.strictEqual(PageUrl.withParams('', { q: 'release notes' }), '?q=release+notes')
    assert.strictEqual(PageUrl.withParams('?q=x', { q: 'x' }), '?q=x', 'an unchanged patch keeps the URL it was given')
  })
})
