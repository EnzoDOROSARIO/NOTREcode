// @vitest-environment happy-dom
import { describe, expect, it } from '@effect/vitest'
import { ThemeMessage, ThemePart, type ThemeModel } from '@notrecode/web-plugin/theme-part'
import { PageTheme, WebTheme } from '@notrecode/web-plugin/theme'
import { Schema } from 'effect'

/**
 * A theme a plugin contributes is picked by id like a built-in one (`web.theme.name`), keeps whether its decoration may
 * move, and paints again once the page connects so its decoration and colours arrive with the first answer.
 */

const model = (theme: WebTheme): ThemeModel => ({ theme, notice: '', saving: false, queued: null, profile: {}, shown: theme, preview: null })
const ran = (step: ReturnType<typeof ThemePart.update>) =>
  step.commands.map(command => (command._tag === 'Interrupt' ? command.name : { name: command.name, args: command.args }))

describe('web: the theme part with contributed themes', () => {
  it('takes any theme id, and whether its decoration moves', () => {
    expect(Schema.decodeUnknownSync(WebTheme)({ mode: 'dark', name: 'koi-pond', motion: true })).toEqual({ mode: 'dark', name: 'koi-pond', motion: true })
  })

  it('picking a contributed theme paints it and saves it with the motion choice kept', () => {
    const step = ThemePart.update(model({ mode: 'system', name: 'default', motion: true }), ThemeMessage.Chose({ name: 'night-reef' }))
    const theme = { mode: 'system', name: 'night-reef', motion: true }
    expect(step.model.theme).toEqual(theme)
    expect(ran(step)).toEqual([
      { name: 'PaintTheme', args: { theme } },
      { name: 'SaveTheme', args: { theme } },
    ])
  })

  it('a frame cap picked beside Motion is saved and painted with the theme, and kept when the theme changes', () => {
    expect(Schema.decodeUnknownOption(WebTheme)({ mode: 'dark', name: 'koi-pond', fps: 45 })._tag).toBe('None')
    const capped = ThemePart.update(model({ mode: 'system', name: 'koi-pond', motion: true }), ThemeMessage.Chose({ fps: 15 }))
    expect(ran(capped)).toEqual([
      { name: 'PaintTheme', args: { theme: { mode: 'system', name: 'koi-pond', motion: true, fps: 15 } } },
      { name: 'SaveTheme', args: { theme: { mode: 'system', name: 'koi-pond', motion: true, fps: 15 } } },
    ])
    const renamed = ThemePart.update(model({ mode: 'system', name: 'koi-pond', motion: true, fps: 15 }), ThemeMessage.Chose({ name: 'snow-pines' }))
    expect(renamed.model.theme).toEqual({ mode: 'system', name: 'snow-pines', motion: true, fps: 15 })
    // A different cap is a different picture to paint, so the installation answering it paints again.
    const theme: WebTheme = { mode: 'light', name: 'warm', motion: true, fps: 30 }
    expect(ran(ThemePart.update(model({ ...theme, fps: 60 }), ThemeMessage.Loaded({ theme })))).toEqual([{ name: 'PaintTheme', args: { theme } }])
  })

  it('the installation answering the same contributed theme paints it again; a built-in one does nothing', () => {
    const koi: WebTheme = { mode: 'light', name: 'koi-pond' }
    expect(ran(ThemePart.update(model(koi), ThemeMessage.Loaded({ theme: koi })))).toEqual([{ name: 'PaintTheme', args: { theme: koi } }])
    const warm: WebTheme = { mode: 'light', name: 'warm' }
    expect(ran(ThemePart.update(model(warm), ThemeMessage.Loaded({ theme: warm })))).toEqual([])
  })

  it("a reload paints the contributed theme's rules it kept before the page connects", () => {
    localStorage.setItem('notrecode.theme.css', ':root[data-theme="moss"][data-scheme="light"]{--notre-color-bg:#f9fcf6;}')
    PageTheme.apply({ mode: 'light', name: 'moss' })
    expect(document.documentElement.dataset['theme']).toBe('moss')
    expect(document.getElementById('notre-theme-contributed')?.textContent).toContain('--notre-color-bg:#f9fcf6;')
  })
})
