import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * Settings › WebMCP: the switch for the MCP-B polyfill, an Effect UI island (`./ui/settings.ts`, loaded by the page
 * from `@maocode/webmcp/ui/settings`). The opt-in is this browser's own (`localStorage`), so the section runs in the
 * page rather than in a sandboxed frame; disabling the plugin removes it with the feature check.
 *
 * Plain data in the shape `ui.contributions` lists: `plugin.ts` contributes it with `contributeUi`.
 */
export const settingsSection = {
  _tag: 'SlotItem',
  plugin: 'webmcp',
  slot: 'settings.sections',
  id: 'webmcp.settings',
  title: 'WebMCP',
  source: { _tag: 'Island', module: '@maocode/webmcp/ui/settings' },
} satisfies UiContribution
