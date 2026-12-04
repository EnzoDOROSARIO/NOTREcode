/**
 * Settings › Leftovers as data, in the shape `ui.contributions` lists (`packages/docklayout/src/contracts.ts`, the
 * `SettingsSection` variant of `UiContribution`): the section list, the palette and the TUI reach it without loading a view.
 *
 * A local interface rather than a value typed by `@maocode/docklayout/contracts`, because `plugins/leftovers` cannot
 * depend on the layout package: `node --run lint:cycles` reports the cycle docklayout → mcp → tools-core → inbox →
 * observability → runs → leftovers → threads → docklayout. The kernel's `contributeEach` selects `ui.contributions` by
 * id in `plugin.ts` (the same seam `plugins/runs` uses), so a kernel without the layout plugin still loads this one.
 * `apps/web/test/ui-metadata-contract.test.ts` pins this entry to the contract, by decoding it and by holding its type
 * where both packages are visible, since this one cannot say `satisfies UiContribution` at home.
 */
export interface LeftoversSettingsEntry {
  readonly _tag: 'SettingsSection'
  readonly plugin: string
  readonly id: string
  readonly title: string
  readonly group: 'plugins'
  readonly category: 'data'
  readonly keywords: string
  readonly icon?: string
  readonly source: { readonly _tag: 'Island'; readonly module: string }
}

/**
 * Settings › Leftovers: its own `./ui/leftovers` export, loaded when a person opens the section, so the shell's entry
 * chunk carries none of it. It replaced `ui/leftovers.js`, a page module in this package's `ui/` folder served over
 * `ui.module` (plans/17).
 */
export const leftoversSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'leftovers',
  id: 'leftovers.settings',
  title: 'Leftovers',
  group: 'plugins',
  category: 'data',
  keywords: 'cleanup worktrees processes',
  icon: 'trash',
  source: { _tag: 'Island', module: '@maocode/leftovers/ui/leftovers' },
} satisfies LeftoversSettingsEntry
