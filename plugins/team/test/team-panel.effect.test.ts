import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import Island, { Team, TeamNoDeps, TeamMessage, LoadTeam, urlParams } from '../src/ui/team.ts'
import { teamPanel } from '../src/ui-metadata.ts'

/**
 * Team is the team plugin's own panel kind (audit finding 3): one for the installation, contributed from its `./ui/team`
 * island under the id layouts and links already name, with its choices in its own URL parameters (`p.team.*`).
 */

describe('Team is the team plugin’s panel', () => {
  it('is a panel kind drawn by the plugin’s island, declaring its own URL parameters', () => {
    assert.deepInclude(teamPanel, { plugin: 'team', id: 'team', multiple: false })
    assert.deepStrictEqual(teamPanel.source, { _tag: 'Island', module: '@maocode/team/ui/team' })
    assert.strictEqual(Island.component, Team)
    assert.strictEqual(Island.urlParams, urlParams)
  })

  // Writing-plugins rule 7: two panels of the kind keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other’s empty list alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(TeamNoDeps, {})
      const second = yield* HtmlScene.make(TeamNoDeps, {})
      first.resolve(LoadTeam, TeamMessage.Failed({ message: 'boom' }))
      second.resolve(LoadTeam, TeamMessage.Loaded({ teams: [], rows: [], problems: [] }))
      first.expect(HtmlLocator.role('alert')).toExist().expect(Locator.attr('id', 'team-empty')).toBeAbsent()
      second.expect(Locator.attr('id', 'team-empty')).toExist().expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
