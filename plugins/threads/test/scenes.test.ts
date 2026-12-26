import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { SceneIndex } from '@notrecode/ui-scenes/discovery'
import { SceneKernel } from '@notrecode/ui-scenes/kernel'
import { threadsList } from '../src/contracts.ts'
import { threadsFacts } from '../src/facts-contracts.ts'
import { projectsList } from '../src/projects-contracts.ts'
import scenes from '../ui/scenes.ts'

/** The thread list's scenes answer its reads through the operations' own Schemas, so a changed answer shows here first. */

const kernelFor = (id: string) => {
  const found = scenes.scenes.find(each => each.id === id)
  assert.isDefined(found, `scene ${id} is declared`)
  return Effect.runSync(SceneKernel.make({ scene: id, fixtures: found.fixtures }))
}

describe('the thread list scenes', () => {
  it('declares one scene per state of the list, and the phone', () => {
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/threads/ui/scenes.ts', scenes }]).toSorted(), [
      'threads-empty',
      'threads-error',
      'threads-loading',
      'threads-phone',
      'threads-populated',
    ])
  })

  for (const id of ['threads-populated', 'threads-phone'])
    it.effect(`${id} decodes as the list's own reads: a thread that asks, one at work and an unread answer`, () =>
      Effect.gen(function* () {
        const kernel = kernelFor(id)
        const { threads } = yield* kernel.client.invoke(threadsList, {})
        const { facts } = yield* kernel.client.invoke(threadsFacts, { threads: threads.map(each => each.id) })
        const { projects } = yield* kernel.client.invoke(projectsList, {})
        assert.deepStrictEqual(
          facts.map(each => [each.thread, each.state, each.unread]),
          [
            ['t1', 'waiting', true],
            ['t2', 'working', false],
            ['t3', 'idle', true],
            ['t4', 'idle', false],
            ['t5', 'idle', false],
          ],
        )
        assert.deepStrictEqual(
          threads.map(each => each.id),
          facts.map(each => each.thread),
        )
        assert.deepStrictEqual(
          projects.map(each => each.path),
          [...new Set(threads.map(each => each.project))],
        )
        assert.deepStrictEqual(kernel.refusedCalls(), [])
      }),
    )
})
