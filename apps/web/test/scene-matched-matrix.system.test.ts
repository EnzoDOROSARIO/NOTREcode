import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Scheme } from '../sandbox/model.ts'
import { captureLink } from './scene-captures.ts'

/**
 * One scene in every cell it can be shown in — 1280 and 390, light and dark — the phone/desktop theme matrix of
 * `plans/sandbox.md` §5B and VISION §16.21. The scene id never changes between the four cells, so the only things that
 * differ between two pictures are the viewport and the scheme: a cell that also changed scene would prove nothing.
 *
 * This is controlled evidence, not a production preference: the canonical capture stays one dark PNG per declared scene,
 * and nothing here reaches the app.
 */

/** The populated Health scene: two background failures, one of them recovered, with the doctor's report beside them. */
const scene = 'health-populated'

/** The four cells, in the order the matrix reads them: the desktop pair first, then the phone pair. */
const cells: ReadonlyArray<{ readonly viewport: '1280' | '390'; readonly scheme: Scheme }> = [
  { viewport: '1280', scheme: 'light' },
  { viewport: '1280', scheme: 'dark' },
  { viewport: '390', scheme: 'light' },
  { viewport: '390', scheme: 'dark' },
]

describe('the matched scene matrix', () => {
  it.effect('resolves one scene id to four distinct links, one per viewport and scheme', () =>
    Effect.sync(() => {
      const links = cells.map(cell => captureLink(scene, cell.viewport, cell.scheme))
      assert.deepStrictEqual(links, [
        '/?scene=health-populated&viewport=1280&scheme=light',
        '/?scene=health-populated&viewport=1280&scheme=dark',
        '/?scene=health-populated&viewport=390&scheme=light',
        '/?scene=health-populated&viewport=390&scheme=dark',
      ])
      assert.strictEqual(new Set(links).size, cells.length, 'four cells, four URLs')
      for (const link of links) assert.strictEqual(new URL(link, 'http://page.invalid').searchParams.get('scene'), scene)
      // The canonical per-scene capture does not move: no scheme asked for is the scheme it records.
      assert.strictEqual(captureLink(scene, '390'), '/?scene=health-populated&viewport=390&scheme=dark')
    }),
  )
})
