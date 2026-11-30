/**
 * Settings › Leftovers as data, in the shape `ui.contributions` lists (`packages/docklayout/src/contracts.ts`, the
 * `SlotItem` variant of `UiContribution`): the section list, the palette and the TUI reach it without loading a view.
 *
 * Plain data here rather than a value typed by `@maocode/docklayout/contracts`, because `plugins/leftovers` cannot
 * depend on the layout package: the cycle would be docklayout → mcp → tools-core → inbox → runs → leftovers. The
 * kernel's `contributeEach` selects `ui.contributions` by id in `plugin.ts` (the same seam `plugins/runs` uses), so a
 * kernel without the layout plugin still loads this one. `plugins/leftovers/test/ui.effect.test.ts` pins the exact
 * value, and the layout decodes it with its own Schema when the page registers the entry.
 */
export interface LeftoversSettingsEntry {
  readonly _tag: 'SlotItem'
  readonly plugin: string
  readonly slot: string
  readonly id: string
  readonly title: string
  readonly icon?: string
  readonly source: { readonly _tag: 'Island'; readonly module: string }
}

/**
 * Settings › Leftovers: its own `./ui/leftovers` export, loaded when a person opens the section, so the shell's entry
 * chunk carries none of it. It replaced `ui/leftovers.js`, a page module in this package's `ui/` folder served over
 * `ui.module` (plans/17).
 */
export const leftoversSettingsSection = {
  _tag: 'SlotItem',
  plugin: 'leftovers',
  slot: 'settings.sections',
  id: 'leftovers.settings',
  title: 'Leftovers',
  icon: 'trash',
  source: { _tag: 'Island', module: '@maocode/leftovers/ui/leftovers' },
} satisfies LeftoversSettingsEntry
