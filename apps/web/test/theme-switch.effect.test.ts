// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { ThemeSwitch, ThemeSwitchEvents, ThemeSwitchMessage } from '../src/web/views/theme-component.ts'
import { type ThemeFacts, themeFacts } from '../src/web/views/theme-facts.ts'

/**
 * The theme switch as an Effect UI island: the Theme Bundle keeps the choice, the save in flight and why a save failed,
 * because the palette, `page.theme.choose` and the profile's look act on them; the switch draws the scheme painted now
 * and asks for the next one (system → light → dark).
 */

const facts = (seed: Partial<ThemeFacts> = {}): ThemeFacts => ({ mode: 'system', saving: false, notice: '', ...seed })

const opened = (compact: boolean, seed: Partial<ThemeFacts> = {}) =>
  Effect.gen(function* () {
    themeFacts.publish(facts(seed))
    return yield* HtmlScene.make(ThemeSwitch, { compact })
  })

const theSwitch = Locator.attr('id', 'theme-switch')

describe('web: the theme switch island', () => {
  it.effect('says the scheme it paints, that it is saved, and asks for the next scheme', () =>
    Effect.gen(function* () {
      const s = yield* opened(false)
      s.expect(theSwitch)
        .toHaveAttribute('data-theme-mode', 'system')
        .expect(theSwitch)
        .toHaveAttribute('data-theme-saved', 'true')
        .expect(theSwitch)
        .toHaveAttribute('data-theme-notice', false)
        .expect(theSwitch)
        .toHaveAttribute('data-tip', 'Theme: System (switch to light)')
        .expect(HtmlLocator.role('button', { name: 'Theme: System' }))
        .toExist()
        .expect(theSwitch)
        .toHaveText('Theme: System')
      s.click(theSwitch).emitted(ThemeSwitchEvents.Chose({ mode: 'light' }))
      s.subscription('facts', ThemeSwitchMessage.Received({ facts: facts({ mode: 'light', saving: true }) }))
      s.expect(theSwitch).toHaveAttribute('data-theme-mode', 'light').expect(theSwitch).toHaveAttribute('data-theme-saved', 'false')
      s.click(theSwitch).emitted(ThemeSwitchEvents.Chose({ mode: 'dark' }))
      s.subscription('facts', ThemeSwitchMessage.Received({ facts: facts({ mode: 'dark' }) }))
      s.click(theSwitch).emitted(ThemeSwitchEvents.Chose({ mode: 'system' }))
    }),
  )

  it.effect('a save that failed is the title and a data attribute', () =>
    Effect.gen(function* () {
      const notice = 'The theme applies to this page only.'
      const s = yield* opened(false, { mode: 'dark', notice })
      s.expect(theSwitch).toHaveAttribute('data-theme-notice', notice).expect(theSwitch).toHaveAttribute('data-tip', notice)
    }),
  )

  it.effect('the rail draws the icon alone, named by its label', () =>
    Effect.gen(function* () {
      const s = yield* opened(true, { mode: 'dark' })
      s.expect(HtmlLocator.role('button', { name: 'Theme: Dark' }))
        .toExist()
        .expect(theSwitch)
        .toHaveAttribute('data-theme-mode', 'dark')
      s.click(theSwitch).emitted(ThemeSwitchEvents.Chose({ mode: 'system' }))
    }),
  )
})
