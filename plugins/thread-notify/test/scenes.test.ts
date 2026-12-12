import { assert, describe, it } from '@effect/vitest'
import { threadsList } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { threadsSubscriptions } from '../src/contracts.ts'
import scenes from '../ui/scenes.ts'

/** The Subscriptions panel's scenes (`plugins/thread-notify/ui/scenes.ts`) answer its two reads through their Schemas. */
const kernelFor = (id: string) => {
  const found = scenes.scenes.find(each => each.id === id)
  assert.isDefined(found, `scene ${id} is declared`)
  return Effect.runSync(SceneKernel.make({ scene: id, fixtures: found.fixtures }))
}

describe('the Subscriptions panel scenes', () => {
  it('declares the entry states plus a phone viewport, each named for the plugin that owns it', () => {
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/thread-notify/ui/scenes.ts', scenes }]), [
      'thread-notify-empty',
      'thread-notify-error',
      'thread-notify-loading',
      'thread-notify-phone',
      'thread-notify-populated',
    ])
  })

  it.effect('the populated scene decodes as threads.list and threads.subscriptions: three heard, one hearing', () =>
    Effect.gen(function* () {
      const kernel = kernelFor('thread-notify-populated')
      const page = yield* kernel.client.invoke(threadsList, { limit: 50 })
      const pair = yield* kernel.client.invoke(threadsSubscriptions, { thread: page.threads[0]?.id ?? '' })
      assert.strictEqual(pair.watching.length, 3)
      assert.strictEqual(pair.watchers.length, 1)
      assert.deepStrictEqual(kernel.refusedCalls(), [])
    }),
  )
})
