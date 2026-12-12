import { assert, describe, it } from '@effect/vitest'
import { fsReadImage } from '@notrecode/tools-core/contracts'
import { Effect } from 'effect'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { artifactsMedia } from '../src/contracts.ts'
import scenes from '../ui/scenes.ts'

/** The Media panel's scenes (`plugins/artifacts/ui/scenes.ts`) answer its reads through their Schemas. */
const kernelFor = (id: string) => {
  const found = scenes.scenes.find(each => each.id === id)
  assert.isDefined(found, `scene ${id} is declared`)
  return Effect.runSync(SceneKernel.make({ scene: id, fixtures: found.fixtures }))
}

describe('the Media panel scenes', () => {
  it('declares the entry states, a phone viewport and the all-threads panel', () => {
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/artifacts/ui/scenes.ts', scenes }]), [
      'artifacts-empty',
      'artifacts-error',
      'artifacts-loading',
      'artifacts-phone',
      'artifacts-populated',
      'artifacts-populated-all',
    ])
  })

  it.effect('the populated scene decodes as artifacts.media: a busy day, a before/after pair, a page, a file and a named image', () =>
    Effect.gen(function* () {
      const kernel = kernelFor('artifacts-populated')
      const page = yield* kernel.client.invoke(artifactsMedia, { thread: 't1', limit: 2000 })
      assert.isAbove(page.items.length, 24, 'enough on one day for hour dividers')
      assert.deepStrictEqual(
        page.items.filter(item => item.pair !== null).map(item => item.pair),
        ['after', 'before'],
      )
      assert.deepStrictEqual([...new Set(page.items.map(item => item.kind))].toSorted(), ['card', 'file', 'screenshot'])
      const named = yield* kernel.client.invoke(fsReadImage, { path: 'docs/shots/mobile-nav.png', thread: 't1' })
      assert.strictEqual(named.mediaType, 'image/png')
      assert.deepStrictEqual(kernel.refusedCalls(), [])
    }),
  )
})
