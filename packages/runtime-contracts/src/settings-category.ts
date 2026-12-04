import { Schema } from 'effect'

/**
 * The headings Settings lists its sections under, in the order it draws them, and the area a plugin declares in its
 * manifest: one taxonomy, so the Plugins page groups plugins by the same words the settings list uses.
 */
export const SettingsCategory = Schema.Literals(['general', 'models', 'data', 'advanced', 'plugins'])
export type SettingsCategory = typeof SettingsCategory.Type

export const settingsCategoryTitles = {
  general: 'General',
  models: 'Agents & models',
  data: 'Data',
  advanced: 'Advanced',
  plugins: 'Plugins',
} satisfies Record<SettingsCategory, string>
