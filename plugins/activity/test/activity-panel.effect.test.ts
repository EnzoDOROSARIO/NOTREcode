import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import Island, { Activity, ActivityNoDeps, ActivityMessage, activityUrl, LoadActivity } from '../src/ui/activity.ts'
import { activityPanel } from '../src/ui-metadata.ts'

/**
 * Activity is the activity plugin's own panel kind (audit finding 3): one for the installation, contributed from its `./ui/activity`
 * island under the id layouts and links already name, with its choices in its own URL state (`p.activity.<panel>.*`).
 */

describe('Activity is the activity plugin’s panel', () => {
  it('is a panel kind drawn by the plugin’s island, keeping its choices in its own URL state', () => {
    assert.deepInclude(activityPanel, { plugin: 'activity', id: 'activity', multiple: false })
    assert.deepStrictEqual(activityPanel.source, { _tag: 'Island', module: '@notrecode/activity/ui/activity' })
    assert.strictEqual(Island.component, Activity)
    assert.strictEqual(activityUrl.nameOf({ instance: 'p3', name: 'level' }), 'p.activity.p3.level')
  })

  // Writing-plugins rule 7: two panels of the kind keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other’s empty list alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(ActivityNoDeps, {}).pipe(Effect.map(s => s.resolve(activityUrl.reading, activityUrl.defaults)))
      const second = yield* HtmlScene.make(ActivityNoDeps, {}).pipe(Effect.map(s => s.resolve(activityUrl.reading, activityUrl.defaults)))
      first.resolve(LoadActivity, ActivityMessage.Failed({ message: 'boom' }))
      second.resolve(LoadActivity, ActivityMessage.Loaded({ entries: [], kinds: [], now: 0 }))
      first.expect(HtmlLocator.role('alert')).toExist().expect(Locator.attr('id', 'activity-empty')).toBeAbsent()
      second.expect(Locator.attr('id', 'activity-empty')).toExist().expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
