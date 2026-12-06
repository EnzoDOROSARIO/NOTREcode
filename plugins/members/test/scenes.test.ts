import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { threadsAccess } from '../src/contracts.ts'
import scenes from '../ui/scenes.ts'

/** Who needs approval's scenes (`plugins/members/ui/scenes.ts`) answer its one read through its Schema. */
describe('the Who needs approval scenes', () => {
  it('declares the entry states plus a phone viewport, each named for the plugin that owns it', () => {
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/members/ui/scenes.ts', scenes }]), [
      'members-empty',
      'members-error',
      'members-loading',
      'members-phone',
      'members-populated',
    ])
  })

  it.effect('the populated scene decodes as threads.access, a manager with people who cannot approve picked', () =>
    Effect.gen(function* () {
      const found = scenes.scenes.find(each => each.id === 'members-populated')
      assert.isDefined(found)
      const kernel = yield* SceneKernel.make({ scene: 'members-populated', fixtures: found?.fixtures ?? [] })
      const access = yield* kernel.client.invoke(threadsAccess, { thread: 't1' })
      assert.strictEqual(access.approvals, 'by-role')
      assert.include(access.rights, 'manage')
      assert.deepStrictEqual(kernel.refusedCalls(), [])
    }),
  )
})
