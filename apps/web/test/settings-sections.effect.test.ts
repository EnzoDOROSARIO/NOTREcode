// @vitest-environment happy-dom
import { HtmlCommand } from '@effect/ui/html'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { SettingsSections, SettingsSectionsEvents, SettingsSectionsMessage } from '../src/web/views/settings-sections-component.ts'
import { type SettingsSectionsFacts, settingsSectionsFacts } from '../src/web/views/settings-sections-facts.ts'

/**
 * Settings' section list as an Effect UI island: the shell keeps the filter, the focused row and the phone's push
 * (`settings-sections.ts`), because its commands and the address bar act on them, and draws the shown section's panel
 * itself. The island draws the filter, the grouped tablist and the phone's Back, and reports every choice up.
 */

const facts = (seed: Partial<SettingsSectionsFacts> = {}): SettingsSectionsFacts => ({
  groups: [
    {
      title: 'General',
      sections: [
        { value: 'general', label: 'General', index: 0 },
        { value: 'profile', label: 'Profile', index: 1 },
      ],
    },
    { title: 'Data', sections: [{ value: 'usage', label: 'Usage', index: 2 }] },
  ],
  filter: true,
  query: '',
  focused: 'general',
  selected: 'general',
  activeLabel: 'General',
  phone: false,
  pushed: false,
  ...seed,
})

const opened = (seed: Partial<SettingsSectionsFacts> = {}) =>
  Effect.gen(function* () {
    settingsSectionsFacts.publish(facts(seed))
    return yield* HtmlScene.make(SettingsSections, {})
  })

const row = (value: string) => Locator.attr('data-settings-section', value)

describe('web: Settings sections island', () => {
  it.effect('draws one vertical tablist, grouped, with the shown section as the tab stop', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(HtmlLocator.role('tablist', { name: 'Settings sections' }))
        .toHaveAttribute('aria-orientation', 'vertical')
        .expect(Locator.attr('data-settings-group', 'General'))
        .toExist()
        .expect(Locator.attr('data-settings-group', 'Data'))
        .toExist()
        .expect(Locator.attr('id', 'settings-section-0'))
        .toHaveAttribute('aria-selected', 'true')
        .expect(Locator.attr('id', 'settings-section-0'))
        .toHaveAttribute('tabindex', '0')
        .expect(Locator.attr('id', 'settings-section-0'))
        .toHaveAttribute('aria-controls', 'settings-section-panel')
        .expect(row('usage'))
        .toHaveAttribute('tabindex', '-1')
        .expect(row('usage'))
        .toHaveAttribute('aria-selected', 'false')
        .expect(row('usage'))
        .toHaveText('Usage')
        .expect(Locator.attr('id', 'settings-filter'))
        .toHaveAttribute('aria-label', 'Filter settings sections')
        .expect(Locator.attr('id', 'settings-section-back'))
        .toBeAbsent()
    }),
  )

  it.effect('a short list draws no filter', () =>
    Effect.gen(function* () {
      const s = yield* opened({ filter: false })
      s.expect(Locator.attr('id', 'settings-filter')).toBeAbsent()
    }),
  )

  it.effect('typing in the filter reports it, and a filter the address bar names arrives as a fact', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.type(Locator.attr('id', 'settings-filter'), 'usage').emitted(SettingsSectionsEvents.Filtered({ value: 'usage' }))
      s.expect(Locator.attr('id', 'settings-filter')).toHaveValue('usage')
      s.subscription('facts', SettingsSectionsMessage.Received({ facts: facts({ query: '' }) }))
      s.expect(Locator.attr('id', 'settings-filter')).toHaveValue('')
    }),
  )

  it.effect('the arrows, Home and End move the focus through the rows and wrap; Enter and a click open a section', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.keydown(row('general'), 'ArrowDown').emitted(SettingsSectionsEvents.Focused({ value: 'profile' }))
      s.resolve(HtmlCommand.Focus, { found: true })
      s.expect(row('profile')).toHaveAttribute('tabindex', '0')
      s.keydown(row('profile'), 'End').emitted(SettingsSectionsEvents.Focused({ value: 'usage' }))
      s.resolve(HtmlCommand.Focus, { found: true })
      s.keydown(row('usage'), 'ArrowDown').emitted(SettingsSectionsEvents.Focused({ value: 'general' }))
      s.resolve(HtmlCommand.Focus, { found: true })
      s.keydown(row('general'), 'ArrowUp').emitted(SettingsSectionsEvents.Focused({ value: 'usage' }))
      s.resolve(HtmlCommand.Focus, { found: true })
      s.keydown(row('usage'), 'Home').emitted(SettingsSectionsEvents.Focused({ value: 'general' }))
      s.resolve(HtmlCommand.Focus, { found: true })
      s.keydown(row('general'), 'Tab').expectIgnored()
      s.keydown(row('usage'), 'Enter').emitted(SettingsSectionsEvents.Opened({ value: 'usage', push: false }))
      s.click(row('profile')).emitted(SettingsSectionsEvents.Opened({ value: 'profile', push: false }))
      s.keydown(Locator.attr('id', 'settings-filter'), 'ArrowDown').emitted(SettingsSectionsEvents.Focused({ value: 'general' }))
      s.resolve(HtmlCommand.Focus, { found: true })
    }),
  )

  it.effect('a phone opens a section pushed, draws Back with its title, and Back returns the focus to the row', () =>
    Effect.gen(function* () {
      const s = yield* opened({ phone: true })
      s.click(row('usage')).emitted(SettingsSectionsEvents.Opened({ value: 'usage', push: true }))
      s.subscription(
        'facts',
        SettingsSectionsMessage.Received({ facts: facts({ phone: true, pushed: true, selected: 'usage', focused: 'usage', activeLabel: 'Usage' }) }),
      )
      s.expect(HtmlLocator.role('tablist', { name: 'Settings sections' }))
        .toBeAbsent()
        .expect(Locator.attr('id', 'settings-section-back'))
        .toHaveText('Back')
        .expect(Locator.text('Usage'))
        .toExist()
      s.click(Locator.attr('id', 'settings-section-back')).emitted(SettingsSectionsEvents.Back())
      s.subscription('facts', SettingsSectionsMessage.Received({ facts: facts({ phone: true, selected: 'usage', focused: 'usage', activeLabel: 'Usage' }) }))
      s.expectHas(HtmlCommand.Focus).resolve(HtmlCommand.Focus, { found: true })
      s.expect(row('usage')).toHaveAttribute('aria-selected', 'true')
    }),
  )
})
