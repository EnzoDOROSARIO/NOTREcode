import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * Pair a phone (owner round 9, dshfiles' sidebar QR): a one-time sign-in link to this server's web UI as a QR code a
 * phone's camera opens, minted through `web.login` on a person's press. The panel is this plugin's island, loaded only
 * when it is drawn.
 */
export const pairPhonePanel = {
  _tag: 'PanelKind',
  plugin: 'web-app',
  id: 'pair-phone',
  title: 'Pair a phone',
  icon: 'qr',
  multiple: false,
  description: 'A one-time QR code that signs a phone in to this maocode.',
  source: { _tag: 'Island', module: '@maocode/web-app/ui/pair-phone' },
} satisfies UiContribution

/**
 * The left rail foot's QR (DSH's footer: link, QR, settings): a command item the page draws as one of its own rail
 * buttons (a row of the phone's menu). Rank 550: after the theme switch (500), right before Settings (600).
 */
export const pairPhoneLauncher = {
  _tag: 'SlotItem',
  plugin: 'web-app',
  slot: 'shell.rail-foot',
  id: 'pair-phone',
  title: 'Pair a phone',
  icon: 'qr',
  rank: 550,
  source: { _tag: 'Command', command: 'page.panel.open', input: { kind: 'pair-phone' } },
} satisfies UiContribution
