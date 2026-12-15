import { Schema } from 'effect'
import { makePanelChannels } from '@notrecode/web-plugin/panel-channel'
import { themeModes } from '@notrecode/web-plugin/theme'

/**
 * What the theme switch draws, as the Theme Bundle publishes it on every draw (`theme.ts`): the Bundle keeps the choice,
 * because the palette, `page.theme.choose` and the active profile's look act on it; the switch
 * (`theme-component.ts`) draws it and asks for the next scheme.
 */
export const ThemeFacts = Schema.Struct({
  /** The scheme painted now: the profile's ask over the person's choice. */
  mode: Schema.Literals(themeModes),
  /** A choice is on its way to `web.theme` (a reload then would read the previous one back). */
  saving: Schema.Boolean,
  /** Why the choice could not be saved for the installation. */
  notice: Schema.String,
})
export type ThemeFacts = typeof ThemeFacts.Type

/** One switch's facts per page: the rail and the phone's menu draw the same choice. */
export const themeFacts = makePanelChannels<ThemeFacts>({
  empty: { mode: 'system', saving: false, notice: '' },
  same: (left, right) => left.mode === right.mode && left.saving === right.saving && left.notice === right.notice,
}).of('page')
