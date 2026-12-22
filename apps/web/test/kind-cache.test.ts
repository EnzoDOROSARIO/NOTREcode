// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { KindCache } from '../src/web/shell/kind-cache.ts'

/**
 * The panel kinds' remembered titles and icons, at the level `boot-titles.system.test.ts` proves on the drawn page: a
 * restored layout's first paint has no registry to ask, so what this cache holds is exactly what the rail and the tabs
 * wear until the plugins' UI registers.
 *
 * What the browser test adds on top is the paint itself, and that a failed `ui.contributions` read is asked again; both
 * stay in the system test. This file is the half that needs no page.
 */

const shown = (kinds: Parameters<typeof KindCache.of>[0]) => KindCache.of(kinds)

describe('the panel kinds this device last saw', () => {
  it('keeps each kind under the title it draws, with its icon only when it has one', () => {
    assert.deepStrictEqual(
      shown([
        { id: 'vcs-history', title: 'Version control', icon: 'history' },
        { id: 'workstream.work', title: 'Work' },
      ]),
      {
        'vcs-history': { title: 'Version control', icon: 'history' },
        'workstream.work': { title: 'Work' },
      },
    )
  })

  it('reads back through the device store, and a stored value of another shape reads as nothing', () => {
    globalThis.localStorage.clear()
    assert.deepStrictEqual(KindCache.read(), {}, 'a device that never saw a kind draws a quiet bar')

    const kinds = shown([{ id: 'threads', title: 'Threads', icon: 'messages' }])
    globalThis.localStorage.setItem('notrecode.panel-kinds', JSON.stringify(kinds))
    assert.deepStrictEqual(KindCache.read(), kinds, 'the remembered kinds are the ones the next boot paints')

    globalThis.localStorage.setItem('notrecode.panel-kinds', JSON.stringify({ threads: 'Threads' }))
    assert.deepStrictEqual(KindCache.read(), {}, 'another shape is not a set of titles')
    globalThis.localStorage.clear()
  })

  it('tells two sets of kinds apart by what they draw, not by their key order alone', () => {
    const one = shown([{ id: 'a', title: 'A' }])
    assert.isTrue(KindCache.same(one, shown([{ id: 'a', title: 'A' }])), 'the same kinds compare the same')
    assert.isFalse(KindCache.same(one, shown([{ id: 'a', title: 'B' }])), 'a renamed kind is a new set')
    assert.isFalse(KindCache.same(one, shown([{ id: 'a', title: 'A', icon: 'x' }])), 'a kind that gains its icon is a new set')
  })
})
