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
 * Access requests: the people asking this server to let them in, each approved or refused by a person. Each pending
 * request is also an inbox notice (`web.access-request`), so the pill counts them again on every `inbox.watch` change.
 */
export const accessRequestsPanel = {
  _tag: 'PanelKind',
  plugin: 'web-app',
  id: 'access-requests',
  title: 'Access requests',
  icon: 'users',
  multiple: false,
  description: 'People asking to join, to approve or refuse.',
  badge: { operation: 'web.accessRequests', field: 'requests', watch: 'inbox.watch' },
  source: { _tag: 'Island', module: '@maocode/web-app/ui/access-requests' },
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

/**
 * DSH's Copy URL for agents (owner round 10, the rail foot's link): this server's address onto the clipboard, read from
 * `runtime.info`, so a person pastes it into an agent or another machine. A person runs it; the palette lists it too.
 */
export const copyUrlCommand = {
  _tag: 'PageCommand',
  plugin: 'web-app',
  id: 'page.webapp.copyurl',
  title: 'Copy the maocode URL',
  description: "Puts this server's address (`runtime.info` server.url) on the page's clipboard, for an agent or another machine to reach it.",
  // An empty Struct's JSON Schema is `{ not: null }`, which the page cannot read back: the object is spelled out.
  input: { type: 'object', properties: {}, additionalProperties: false },
  authority: 'human',
  readOnly: true,
  run: { _tag: 'Copy', operation: 'runtime.info', input: {}, field: 'server.url' },
  palette: [{ label: 'Copy the maocode URL', keywords: 'link address share agents server', input: {} }],
} satisfies UiContribution

/** The rail foot's link (DSH's footer: link, QR, settings): rank 540, right before Pair a phone (550). */
export const copyUrlLauncher = {
  _tag: 'SlotItem',
  plugin: 'web-app',
  slot: 'shell.rail-foot',
  id: 'copy-url',
  title: 'Copy the maocode URL',
  icon: 'link',
  rank: 540,
  source: { _tag: 'Command', command: 'page.webapp.copyurl', input: {} },
} satisfies UiContribution

/**
 * Settings › Sign-out timer: when this browser signs out, and the two ways to push it out (`web.extend`). Configured on
 * the server, so a Settings section; listed while web-app is on, which is whenever a page is served.
 */
export const signOutTimerSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'web-app',
  id: 'session',
  title: 'Sign-out timer',
  group: 'harness',
  category: 'general',
  icon: 'clock',
  keywords: 'session sign out expiry idle extend timer',
  description: 'How long a browser stays signed in while idle.',
  rank: 10,
  source: { _tag: 'Island', module: '@maocode/web-app/ui/sign-out-timer' },
} satisfies UiContribution

/** Settings › Signed-in browsers: the browsers signed in to this installation, and this device's own sign-out. */
export const browsersSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'web-app',
  id: 'sessions',
  title: 'Signed-in browsers',
  group: 'harness',
  category: 'general',
  icon: 'users',
  keywords: 'sessions browsers devices sign out revoke',
  description: 'The browsers signed in to this installation.',
  rank: 11,
  source: { _tag: 'Island', module: '@maocode/web-app/ui/browsers' },
} satisfies UiContribution
