// @vitest-environment happy-dom
import { assert, it } from '@effect/vitest'
import { mountScene } from '../sandbox/mount.ts'

it('reports the scene and missing press selector when the fixture draws no matching row', async () => {
  const mount = await mountScene({
    plugin: 'leftovers',
    scene: 'leftovers-panel',
    element: document.createElement('div'),
    fixtures: [],
    index: [],
    selectorTimeoutMs: 25,
  })
  try {
    assert.strictEqual(mount.outcome._tag, 'failed')
    if (mount.outcome._tag === 'failed') {
      assert.include(mount.outcome.reason, 'leftovers-panel')
      assert.include(mount.outcome.reason, '[data-row-action="expand"]')
      assert.include(mount.outcome.reason, '25ms')
    }
  } finally {
    await mount.unmount()
  }
})
