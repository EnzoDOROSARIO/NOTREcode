import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { workspacesLanding } from '../src/contracts.ts'
import scenes from '../ui/scenes.ts'

/** The Workspaces board's scenes (`plugins/workspace-jj/ui/scenes.ts`) answer `workspaces.landing` through its Schema. */
const kernelFor = (id: string) => {
  const found = scenes.scenes.find(each => each.id === id)
  assert.isDefined(found, `scene ${id} is declared`)
  return Effect.runSync(SceneKernel.make({ scene: id, fixtures: found.fixtures }))
}

describe('the Workspaces board scenes', () => {
  it('declares the entry states and a phone viewport', () => {
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/workspace-jj/ui/scenes.ts', scenes }]), [
      'workspace-jj-empty',
      'workspace-jj-error',
      'workspace-jj-loading',
      'workspace-jj-phone',
      'workspace-jj-populated',
    ])
  })

  it.effect('the populated scene holds every state, each project counted as its rows say', () =>
    Effect.gen(function* () {
      const kernel = kernelFor('workspace-jj-populated')
      const board = yield* kernel.client.invoke(workspacesLanding, {})
      const states = new Set(board.projects.flatMap(project => project.rows.map(row => row.state)))
      assert.deepStrictEqual([...states].toSorted(), ['blocked', 'clean', 'needs-you', 'ready', 'stale'])
      for (const project of board.projects) assert.strictEqual(project.counts.ready, project.rows.filter(row => row.state === 'ready').length)
      assert.deepStrictEqual(kernel.refusedCalls(), [])
    }),
  )
})
