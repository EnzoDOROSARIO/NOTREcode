import { assert, describe, it } from '@effect/vitest'
import type { Layout, LayoutDocument } from '@notrecode/docklayout'
import { applyThreadUrl } from '../src/web/layout-url.ts'
import { PageUrl } from '../src/web/url-state.ts'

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
    const opened = applyThreadUrl(documentOf(base), { ...PageUrl.initial, thread: 't1' })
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
    const focused = applyThreadUrl(documentOf(elsewhere), { ...PageUrl.initial, thread: 't9' })
    assert.strictEqual(focused.layout.active, 'g2', 'a thread already open in a dock is focused, not duplicated')
    assert.strictEqual(Object.keys(focused.layout.panels).length, Object.keys(elsewhere.panels).length)
  })

  // Multiplayer M8: a guest cannot start a thread, so its invitation's link takes the blank New thread tab instead of
  // opening beside one it could never use.
  it('a guest page opens the linked thread in the blank New thread tab', () => {
    const opened = applyThreadUrl(documentOf(base), { ...PageUrl.initial, thread: 't1' }, { reuseBlank: true })
    assert.deepStrictEqual(opened.layout.panels['p1']?.params, { threadId: 't1' })
    assert.strictEqual(Object.keys(opened.layout.panels).length, 2, 'no tab added')
    assert.strictEqual(opened.layout.groups['g1']?.active, 'p1')
    const owner = applyThreadUrl(documentOf(base), { ...PageUrl.initial, thread: 't1' })
    assert.deepStrictEqual(owner.layout.panels['p1']?.params, { threadId: '' }, 'an owner keeps the New thread tab')
  })

  it('focuses the panel a link names and leaves the layout alone without a thread or panel', () => {
    const focused = applyThreadUrl(documentOf(base), { ...PageUrl.initial, panel: 'p2' })
    assert.strictEqual(focused.layout.groups['g1']?.active, 'p2')
    const untouched = documentOf(base)
    assert.strictEqual(applyThreadUrl(untouched, { thread: '', panel: '', view: '' }), untouched, 'a URL that names no thread or panel changes nothing')
    assert.strictEqual(applyThreadUrl(untouched, PageUrl.initial).layout.panels['p1']?.params['threadId'], '')
  })

  it('opens a view the link names in the main area when the focus sits in a side area', () => {
    const docked: Layout = {
      ...base,
      groups: { ...base.groups, g2: { id: 'g2', panels: ['p4'], active: 'p4' } },
      panels: { ...base.panels, p4: { id: 'p4', kind: 'threads', params: {} } },
      docks: { left: { group: 'g2', collapsed: false, width: 280 }, right: { group: null, collapsed: false, width: 320 } },
      active: 'g2',
      seq: 5,
    }
    const opened = applyThreadUrl(documentOf(docked), { ...PageUrl.initial, view: 'backlog.board' })
    assert.deepStrictEqual(opened.layout.groups['g1']?.panels, ['p1', 'p2', 'p5'], 'the board joins the main group, not the sidebar')
    assert.strictEqual(opened.layout.active, 'g1')
    const thread = documentOf(base)
    assert.strictEqual(applyThreadUrl(thread, { ...PageUrl.initial, view: 'thread' }), thread, 'a thread view without a thread opens nothing')
  })

  it('lands a link from another device on the kind of panel it names, since that device minted the panel id', () => {
    const foreign = applyThreadUrl(documentOf(base), { ...PageUrl.initial, panel: 'p9-elsewhere', view: 'usage' })
    assert.strictEqual(foreign.layout.groups['g1']?.active, 'p2', 'the panel of the kind the link names is focused')
    const opened = applyThreadUrl(documentOf(base), { ...PageUrl.initial, panel: 'p9-elsewhere', view: 'traces' })
    const traces = Object.values(opened.layout.panels).find(panel => panel.kind === 'traces')
    assert.isDefined(traces, 'a kind this layout has no tab of is opened, not dropped')
    assert.strictEqual(opened.layout.groups['g1']?.active, traces?.id, 'and shown in the main area')
    assert.strictEqual(traces?.id, 'p3', 'its id comes from the layout sequence, not the sender')
    const namedHere = applyThreadUrl(documentOf(base), { ...PageUrl.initial, panel: 'p1', view: 'usage' })
    assert.strictEqual(namedHere.layout.groups['g1']?.active, 'p1', 'the panel id wins over the kind when this device has it')
  })
})
