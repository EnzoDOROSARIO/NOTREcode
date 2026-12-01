/**
 * Settings › Notifications as data, in the shape `ui.contributions` lists (`packages/docklayout/src/contracts.ts`, the
 * `SlotItem` variant of `UiContribution`).
 *
 * A local interface rather than a value typed by `@maocode/docklayout/contracts`, because `plugins/inbox` cannot depend
 * on the layout package: `node --run lint:cycles` reports the cycle docklayout → mcp → tools-core → inbox → docklayout.
 * The runtime contributes this entry, so this package needs no dependency on the layout plugin either.
 * `apps/web/test/ui-metadata-contract.test.ts` pins this entry to the contract, by decoding it and by holding its type
 * where both packages are visible, since this one cannot say `satisfies UiContribution` at home.
 */
export interface PushSettingsSectionKind {
  readonly _tag: 'SlotItem'
  readonly plugin: string
  readonly slot: string
  readonly id: string
  readonly title: string
  readonly source: { readonly _tag: 'Island'; readonly module: string }
}

/**
 * Settings › Notifications: the per-device push switch, an Effect UI island (`./ui/push.ts`). The opt-in is the
 * browser's own (`Notification`, `navigator.serviceWorker`, `PushManager`), so the section runs in the page; disabling
 * the plugin removes the section with it.
 */
export const pushSettingsSection = {
  _tag: 'SlotItem',
  plugin: 'web-push',
  slot: 'settings.sections',
  id: 'web-push.settings',
  title: 'Notifications',
  source: { _tag: 'Island', module: '@maocode/inbox/ui/push' },
} satisfies PushSettingsSectionKind
