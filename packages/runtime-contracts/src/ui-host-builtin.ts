import { Schema } from 'effect'

export const UiHostOptions = Schema.Struct({
  /** Plugin id → the folder `ui.module` serves for it: the plugin's package folder joined with its manifest's `ui.root`. */
  folders: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)).annotate({
    description: "Plugin id → the folder `ui.module` serves for that plugin's prebuilt UI files (the package folder joined with its manifest's `ui.root`).",
  }),
})
export type UiHostOptions = typeof UiHostOptions.Type

/**
 * The `ui-host` built-in entry, as data (the runtime builds it with its own `builtin()`). On by default: it holds no
 * state and answers only when a client reads the UI plugins contribute. The host itself is imported when the entry
 * loads, so a boot evaluates only this module.
 */
export const uiHostBuiltin = {
  id: 'ui-host',
  description: 'The UI plugins contribute (panel kinds, slot items, status items, context cards) and the prebuilt UI files they serve.',
  enabledByDefault: true,
  config: UiHostOptions,
  manifest: { tags: ['ui'] as const, area: 'general' as const, name: 'UI host', capabilities: { operations: ['ui.*'], permissions: [] } },
  load: async (config: UiHostOptions) => {
    const { uiHostPlugin } = await import('./ui-host.ts')
    return [uiHostPlugin(config)]
  },
}
