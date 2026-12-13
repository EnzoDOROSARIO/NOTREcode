import { Effect, Queue, Schema, Stream } from 'effect'
import { pageRegistry } from '../shell/page-registry.ts'
import { pageCommandId } from '@notrecode/web-plugin/palette-command'
import { composerRequest } from '@notrecode/web-plugin/composer-requests'

/** A Settings section that fixes something, as `page.settings.section` opens it and its button names it. */
export const SettingsFixTarget = Schema.Struct({ section: Schema.String, title: Schema.String })
export type SettingsFixTarget = typeof SettingsFixTarget.Type

/** The Settings section that fixes `need`, an error's or an empty state's tag, as its plugin declares (`SettingsSection.fixes`). */
const forNeed = (need: string): SettingsFixTarget | null => {
  const found = pageRegistry.settingsSections().find(section => section.fixes?.includes(need) === true)
  return found === undefined ? null : { section: `plugin:${found.id}`, title: found.title }
}

/** How a view offers the fix a plugin declares for an error or an empty state. */
export class SettingsFix {
  static readonly for = forNeed

  /**
   * The fix for `need` again after each change of the page's registry: a view drawn before the plugins' sections arrived
   * (a page opened on the picker) offers the fix once they do, and drops it when its plugin turns off. It starts from
   * the registry as it subscribes, since sections that arrive between a view's first read and its subscription send no
   * later change.
   */
  static readonly changes = (need: string): Stream.Stream<SettingsFixTarget | null> =>
    Stream.callback<SettingsFixTarget | null>(queue =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const unsubscribe = pageRegistry.subscribe(() => Queue.offerUnsafe(queue, forNeed(need)))
          Queue.offerUnsafe(queue, forNeed(need))
          return unsubscribe
        }),
        unsubscribe => Effect.sync(unsubscribe),
      ),
    )

  /** Opens that section as a palette row runs `page.settings.section`, so the button and the command take one path. */
  static readonly open = (section: string) => composerRequest({ _tag: 'RunPage', command: { id: pageCommandId('settings.section'), input: { section } } })
}
