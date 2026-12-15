import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * DSH's Copy URL for agents (owner round 10, the rail foot's link): this server's address onto the clipboard, read from
 * `runtime.info`, so a person pastes it into an agent or another machine. A person runs it; the palette lists it too.
 */
export const copyUrlCommand = {
  _tag: 'PageCommand',
  plugin: 'web-app',
  id: 'page.webapp.copyurl',
  title: 'Copy the NOTREcode URL',
  description: "Puts this server's address (`runtime.info` server.url) on the page's clipboard, for an agent or another machine to reach it.",
  // An empty Struct's JSON Schema is `{ not: null }`, which the page cannot read back: the object is spelled out.
  input: { type: 'object', properties: {}, additionalProperties: false },
  authority: 'human',
  readOnly: true,
  run: { _tag: 'Copy', operation: 'runtime.info', input: {}, field: 'server.url' },
  palette: [{ label: 'Copy the NOTREcode URL', icon: 'link', keywords: 'link address share agents server', input: {} }],
} satisfies UiContribution

/**
 * The rail foot's link (DSH's footer: link, QR, settings): rank 540, right before Pair a phone (550). An island
 * (`./ui/copy-url.ts`), so the press copies an address read beforehand and answers with dshfiles' check.
 */
export const copyUrlLauncher = {
  _tag: 'SlotItem',
  plugin: 'web-app',
  slot: 'shell.rail-foot',
  id: 'copy-url',
  title: 'Copy the NOTREcode URL',
  icon: 'link',
  rank: 540,
  source: { _tag: 'Island', module: '@notrecode/web-app/ui/copy-url' },
} satisfies UiContribution
