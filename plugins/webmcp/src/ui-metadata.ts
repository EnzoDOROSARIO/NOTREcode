import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * Settings › WebMCP: the switch for the MCP-B polyfill, an Effect UI island (`./ui/settings.ts`, loaded by the page
 * from `@notrecode/webmcp/ui/settings`). The opt-in is this browser's own (`localStorage`), so the section runs in the
 * page rather than in a sandboxed frame; disabling the plugin removes it with the feature check.
 *
 * Plain data in the shape `ui.contributions` lists: `plugin.ts` contributes it with `contributeUi`.
 */
export const settingsSection = {
  _tag: 'SettingsSection',
  plugin: 'webmcp',
  id: 'webmcp.settings',
  title: 'WebMCP',
  group: 'plugins',
  keywords: 'browser agent pair mcp-b',
  source: { _tag: 'Island', module: '@notrecode/webmcp/ui/settings' },
} satisfies UiContribution

/**
 * The left rail foot's Pair WebMCP (owner round 6, item 2): a command item the page draws as one of its own rail buttons
 * (a row of the phone's menu); a press shows this tab's pairing (`page.webmcp.pair`), or brings its strip back once
 * paired. Rank 400: after the inbox's Notifications (300), before the theme switch (500).
 */
export const pairLauncher = {
  _tag: 'SlotItem',
  plugin: 'webmcp',
  slot: 'shell.rail-foot',
  id: 'pair-webmcp',
  title: 'Pair WebMCP',
  // The page's tools an agent drives once paired; `tab` drew as a folder beside the Projects folder (dogfood 2026-12-04 #18).
  icon: 'wrench',
  rank: 400,
  source: { _tag: 'Command', command: 'page.webmcp.pair', input: {} },
} satisfies UiContribution
