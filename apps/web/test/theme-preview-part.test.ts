import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { ThemePart, ThemeMessage, type ThemeModel } from '@notrecode/web-plugin/theme-part'

/**
 * The palette's theme quick pick previews a theme on the page as the arrows move over it, as VS Code's theme picker
 * does: `Preview` paints the theme of this page alone and saves nothing, Enter's `Chose` saves it, and Escape's
 * `PreviewEnded` puts back the theme the installation has (owner round 41).
 */
describe('a theme preview from the palette', () => {
  const at = (theme: ThemeModel['theme']): ThemeModel => ({ theme, notice: '', saving: false, queued: null, profile: {}, shown: theme, preview: null })
  const issued = (step: { readonly commands: ReadonlyArray<unknown> }) =>
    // SAFETY: every Command the theme part issues carries `name` and `args` (the Command `Data` all of them share).
    step.commands.map(command => command as { readonly name: string; readonly args: { readonly theme: unknown } })
  const painted = (step: { readonly commands: ReadonlyArray<unknown> }) => issued(step).map(command => [command.name, command.args.theme])

  it.effect('paints the theme the arrow keys were moved to, and saves nothing', () =>
    Effect.sync(() => {
      const step = ThemePart.update(at({ mode: 'dark', name: 'warm' }), ThemeMessage.Preview({ name: 'koi-pond' }))
      assert.deepStrictEqual(painted(step), [['PaintTheme', { mode: 'dark', name: 'koi-pond' }]])
      assert.deepStrictEqual(step.model.theme, { mode: 'dark', name: 'warm' }, 'the installation’s theme is untouched')
      assert.strictEqual(step.model.preview?.name, 'koi-pond')
    }),
  )

  it.effect('previews the system’s scheme as its own row does, over the theme the page has', () =>
    Effect.sync(() => {
      const step = ThemePart.update(at({ mode: 'dark', name: 'warm' }), ThemeMessage.Preview({ mode: 'light' }))
      assert.deepStrictEqual(painted(step), [['PaintTheme', { mode: 'light', name: 'warm' }]])
    }),
  )

  it.effect('puts the page’s own theme back when the quick pick closes without a pick', () =>
    Effect.sync(() => {
      const previewing = ThemePart.update(at({ mode: 'dark', name: 'warm' }), ThemeMessage.Preview({ name: 'koi-pond' })).model
      const ended = ThemePart.update(previewing, ThemeMessage.PreviewEnded())
      assert.deepStrictEqual(painted(ended), [['PaintTheme', { mode: 'dark', name: 'warm' }]])
      assert.isNull(ended.model.preview)
      // Nothing previewed: closing paints nothing at all.
      assert.deepStrictEqual(painted(ThemePart.update(at({ mode: 'dark', name: 'warm' }), ThemeMessage.PreviewEnded())), [])
    }),
  )

  it.effect('Enter saves the previewed theme, and the preview ends with it', () =>
    Effect.sync(() => {
      const previewing = ThemePart.update(at({ mode: 'dark', name: 'warm' }), ThemeMessage.Preview({ name: 'koi-pond' })).model
      const chosen = ThemePart.update(previewing, ThemeMessage.Chose({ name: 'koi-pond' }))
      assert.deepStrictEqual(chosen.model.theme, { mode: 'dark', name: 'koi-pond' })
      assert.isNull(chosen.model.preview, 'the pick is the theme now, not a preview of it')
      assert.deepStrictEqual(
        // SAFETY: every Command carries its `name` (the Command `Data` all of them share).
        chosen.commands.map(command => (command as { readonly name: string }).name),
        ['PaintTheme', 'SaveTheme'],
      )
      // The preview left nothing behind: Escape after Enter repaints nothing (the chosen theme is what is painted).
      const ended = ThemePart.update(chosen.model, ThemeMessage.PreviewEnded())
      assert.deepStrictEqual(painted(ended), [])
    }),
  )
})
