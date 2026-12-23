import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { accountsSettingsSection } from '@notrecode/ai-accounts/ui-metadata'
import { Effect, Option, Stream } from 'effect'
import { pageRegistry } from '../src/web/shell/page-registry.ts'
import { OpenFix, SettingsFix } from '@notrecode/threads/web/settings-fix-component'
import { SettingsFix as Fixes } from '@notrecode/threads/web/settings-fix'

/**
 * Dogfood 2026-12-05 web #3: the button beside an error whose tag a plugin's Settings section declares it fixes
 * (`SettingsSection.fixes`). No section names the tag: nothing draws, the error's words stay the notice.
 */
describe('the fix beside an error', () => {
  it.effect('opens the section that declares it fixes the tag, through page.settings.section', () =>
    Effect.gen(function* () {
      const remove = pageRegistry.registerSettingsSection({
        plugin: 'ai-accounts',
        id: 'ai-accounts.accounts',
        title: 'Accounts',
        group: 'harness',
        fixes: ['AgentModelMissing'],
      })
      yield* Effect.addFinalizer(() => Effect.sync(remove))
      const s = yield* HtmlScene.make(SettingsFix, { need: 'AgentModelMissing' })
      s.expect(Locator.attr('data-part', 'settings-fix')).toHaveText('Open Accounts')
      s.click(Locator.attr('data-part', 'settings-fix'))
      s.expectExact(OpenFix.make({ section: 'plugin:ai-accounts.accounts' })).resolve(OpenFix, { _tag: 'Opened' })
    }),
  )

  // With no model at all, a person's first send fails with `TurnRouteMissing` and an agent's with `AgentModelMissing`.
  for (const need of ['TurnRouteMissing', 'AgentModelMissing'])
    it.effect(`the shipped Accounts section fixes a send refused with ${need}`, () =>
      Effect.gen(function* () {
        const { plugin, id, title, group, fixes } = accountsSettingsSection
        const remove = pageRegistry.registerSettingsSection({ plugin, id, title, group, fixes })
        yield* Effect.addFinalizer(() => Effect.sync(remove))
        const s = yield* HtmlScene.make(SettingsFix, { need })
        s.expect(Locator.attr('data-part', 'settings-fix')).toHaveText('Open Accounts')
      }),
    )

  // A section registered between a view's first read and its subscription was lost: the lander's loaded run drew no fix.
  it.effect('a subscription starts from the fix the registry holds when it opens', () =>
    Effect.gen(function* () {
      const remove = pageRegistry.registerSettingsSection({
        plugin: 'ai-accounts',
        id: 'ai-accounts.accounts',
        title: 'Accounts',
        group: 'harness',
        fixes: ['AgentModelMissing'],
      })
      yield* Effect.addFinalizer(() => Effect.sync(remove))
      const first = yield* Effect.raceFirst(
        Stream.runHead(Fixes.changes('AgentModelMissing')),
        Effect.yieldNow.pipe(Effect.repeat({ times: 50 }), Effect.as(Option.none())),
      )
      assert.deepStrictEqual(first, Option.some({ section: 'plugin:ai-accounts.accounts', title: 'Accounts' }))
    }),
  )

  it.effect('draws nothing for a tag no section fixes', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsFix, { need: 'BudgetExceeded' })
      s.expect(Locator.attr('data-part', 'settings-fix')).toBeAbsent()
    }),
  )
})
