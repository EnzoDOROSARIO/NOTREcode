import { composerRequest } from '@notrecode/web-plugin/composer-requests'
import { pageCommandId } from '@notrecode/web-plugin/palette-command'
import { settingsFix, settingsFixNow } from '@notrecode/web-plugin/settings-fix'
import { Schema } from 'effect'

/** A Settings section that fixes something, as `page.settings.section` opens it and its button names it. */
export const SettingsFixTarget = Schema.Struct({ section: Schema.String, title: Schema.String })
export type SettingsFixTarget = typeof SettingsFixTarget.Type

/**
 * How a view offers the fix a plugin declares for an error or an empty state (`SettingsSection.fixes`). The lookup, its
 * changes and the button's command stay here, beside the lazily drawn component; the page's registry answers them
 * (`@notrecode/web-plugin/settings-fix`), since the view moves into `plugins/threads` (`4f-panel`).
 */
export class SettingsFix {
  static readonly for = (need: string): SettingsFixTarget | null => settingsFixNow(need)

  /**
   * The fix for `need` again after each change of the page's registry: a view drawn before the plugins' sections arrived
   * (a page opened on the picker) offers the fix once they do, and drops it when its plugin turns off. It starts from the
   * registry as it subscribes, since sections that arrive between a view's first read and its subscription send no later
   * change.
   */
  static readonly changes = (need: string) => settingsFix(need)

  /** Opens that section as a palette row runs `page.settings.section`, so the button and the command take one path. */
  static readonly open = (section: string) => composerRequest({ _tag: 'RunPage', command: { id: pageCommandId('settings.section'), input: { section } } })
}
