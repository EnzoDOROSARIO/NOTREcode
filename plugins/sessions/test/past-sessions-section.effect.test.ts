import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import Island, { PastSessions, PastSessionsMessage, PastSessionsNoDeps, pastSessionsUrl, SearchSessions } from '../src/ui/past-sessions.ts'
import { pastSessionsSettingsSection } from '../src/ui-metadata.ts'

/**
 * Settings › Past sessions is the sessions plugin's own section (audit finding 3): listed while the plugin is on, drawn
 * by its `./ui/past-sessions` island. No address bar here, so two instances share nothing but the code.
 */

describe('Settings › Past sessions is the sessions plugin’s own Settings section', () => {
  it('is listed by the plugin and drawn by its island', () => {
    assert.deepInclude(pastSessionsSettingsSection, { plugin: 'sessions', id: 'past-sessions', group: 'harness' })
    assert.deepStrictEqual(pastSessionsSettingsSection.source, { _tag: 'Island', module: '@notrecode/sessions/ui/past-sessions' })
    assert.strictEqual(Island.component, PastSessions)
  })

  // Writing-plugins rule 7: the Settings dialog and a Settings tab are two instances; each keeps its own search.
  it.effect('two instances keep their own state: a failed search in one leaves the other’s empty page alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(PastSessionsNoDeps, {}).pipe(Effect.map(s => s.resolve(pastSessionsUrl.reading, pastSessionsUrl.defaults)))
      const second = yield* HtmlScene.make(PastSessionsNoDeps, {}).pipe(Effect.map(s => s.resolve(pastSessionsUrl.reading, pastSessionsUrl.defaults)))
      first
        .type(Locator.attr('id', 'past-sessions-search'), 'checkout')
        .resolve(pastSessionsUrl.writing, undefined)
        .click(Locator.attr('data-action', 'search'))
        .resolve(SearchSessions, PastSessionsMessage.Failed({ message: 'boom' }))
      first.expect(HtmlLocator.role('alert')).toExist().expect(Locator.attr('id', 'past-sessions-empty')).toBeAbsent()
      second.expect(Locator.attr('id', 'past-sessions-empty')).toExist().expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
