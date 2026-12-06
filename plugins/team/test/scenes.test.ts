import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { teamComments, teamFeed, teamList } from '../src/contracts.ts'
import scenes from '../ui/scenes.ts'

/** The Team panel's scenes (`plugins/team/ui/scenes.ts`) answer its reads through their Schemas. */
const kernelFor = (id: string) => {
  const found = scenes.scenes.find(each => each.id === id)
  assert.isDefined(found, `scene ${id} is declared`)
  return Effect.runSync(SceneKernel.make({ scene: id, fixtures: found.fixtures }))
}

describe('the Team scenes', () => {
  it('declares the entry states, the comments a row opens and a phone viewport, each named for the plugin', () => {
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/team/ui/scenes.ts', scenes }]), [
      'team-comments',
      'team-empty',
      'team-error',
      'team-loading',
      'team-phone',
      'team-populated',
    ])
  })

  it.effect(
    'the populated scene decodes as team.list and team.feed: an owned roster with an admin to demote, shared rows and a teammate that did not answer',
    () =>
      Effect.gen(function* () {
        const kernel = kernelFor('team-populated')
        const [team] = yield* kernel.client.invoke(teamList, {})
        assert.isDefined(team)
        assert.isTrue(team.own)
        assert.deepStrictEqual(
          team.signed.roster.members.map(member => member.role),
          ['admin', 'admin', 'member'],
        )
        const feed = yield* kernel.client.invoke(teamFeed, {})
        assert.deepStrictEqual(
          feed.rows.map(row => row.level),
          ['steerable', 'team', 'team'],
        )
        assert.lengthOf(feed.problems, 1)
        assert.deepStrictEqual(kernel.refusedCalls(), [])
      }),
  )

  it.effect('the comments scene answers team.comments with the notes left on the first shared row', () =>
    Effect.gen(function* () {
      const kernel = kernelFor('team-comments')
      const feed = yield* kernel.client.invoke(teamFeed, {})
      const answer = yield* kernel.client.invoke(teamComments, { thread: feed.rows[0]?.thread ?? '' })
      assert.lengthOf(answer.comments, 2)
      assert.isTrue(answer.comments.every(comment => comment.thread === feed.rows[0]?.thread))
    }),
  )
})
