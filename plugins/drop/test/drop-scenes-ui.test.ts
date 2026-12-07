import { HtmlPlay } from '@effect/ui/html/testing'
import { Locator, TestHost } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { KernelClient } from '@maocode/web-plugin/client'
import { Effect } from 'effect'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { Drops } from '../src/ui/drop.ts'
import scenes from '../ui/scenes.ts'

/**
 * The Drops panel from its scenes: the real island reading each scene's fake kernel, as the showcase and the screenshot
 * runner mount it. `drop.list` decodes through its own output Schema, so a drifted scene fails here.
 */

const panelOn = (id: string) =>
  Effect.gen(function* () {
    const scene = scenes.scenes.find(each => each.id === id)
    assert.isDefined(scene, `scene ${id} is declared`)
    const kernel = yield* SceneKernel.make({ scene: id, fixtures: scene.fixtures })
    return yield* HtmlPlay.make(Drops, {}).pipe(Effect.provide(TestHost.layer()), Effect.provideService(KernelClient, KernelClient.of(kernel.client)))
  })

describe('the Drops panel from its scenes', () => {
  it('declares the four states plus a phone viewport', () => {
    assert.deepStrictEqual(
      scenes.scenes.map(each => `${each.id} ${each.state} ${each.viewport}`),
      ['drop-empty empty desktop', 'drop-loading loading desktop', 'drop-error error desktop', 'drop-populated populated desktop', 'drop-phone phone phone'],
    )
  })

  it.effect('populated: one row per arrival, the screenshot with its thumbnail, and Send file beside the boxes', () =>
    Effect.gen(function* () {
      const play = yield* panelOn('drop-populated')
      yield* play.expect(Locator.attr('data-drop')).toHaveCount(4)
      yield* play.expect(Locator.attr('data-drop-thumb')).toHaveCount(1)
      yield* play.expect(Locator.attr('data-drop-action', 'send-file')).toHaveText('Send file')
    }),
  )

  it.effect('empty: says nothing arrived, and no list claims otherwise', () =>
    Effect.gen(function* () {
      const play = yield* panelOn('drop-empty')
      yield* play.expect(Locator.attr('data-drop-empty')).toHaveText(/Nothing arrived yet/)
      yield* play.expect(Locator.attr('data-drop')).toHaveCount(0)
    }),
  )

  it.effect('error: the read failure with its recovery, never the empty state', () =>
    Effect.gen(function* () {
      const play = yield* panelOn('drop-error')
      yield* play.expect(Locator.attr('id', 'drop-error')).toHaveText(/mao doctor/)
      yield* play.expect(Locator.attr('data-drop-empty')).toHaveCount(0)
    }),
  )
})
