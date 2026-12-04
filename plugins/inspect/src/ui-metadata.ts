import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The inspector in `shell.overlays`: it listens for Alt+click (and, in inspect mode, a long press) anywhere on the page,
 * and draws the "Why is this here?" card for the item under it. It loads only while the plugin is on.
 */
const inspector = {
  _tag: 'SlotItem',
  plugin: 'inspect',
  slot: 'shell.overlays',
  id: 'inspect.card',
  title: 'Inspect',
  rank: 450,
  source: { _tag: 'Island', module: '@maocode/inspect/ui/inspector' },
} satisfies UiContribution

/**
 * Inspect mode as a typed page command: the palette's "Inspect UI" and an agent's `page.inspect.mode { on }` write the
 * same setting (`inspect.outlines`), so the mode is state any client reads back (`inspect.mode`).
 */
const modeCommand = {
  _tag: 'PageCommand',
  plugin: 'inspect',
  id: 'page.inspect.mode',
  title: 'Inspect UI',
  description:
    'Turns inspect mode on or off: a thin outline around every item of the page regions, Alt+click (or a long press on a phone) opens the card saying which plugin put it there. Run only when the user asked.',
  input: {
    type: 'object',
    properties: { on: { type: 'boolean', description: '`true` turns inspect mode on, `false` off.' } },
    required: ['on'],
    additionalProperties: false,
  },
  authority: 'any',
  run: { _tag: 'Operation', operation: 'config.set', input: { key: 'inspect.outlines', value: '{input.on}' } },
  palette: [
    { label: 'Inspect UI', keywords: 'inspect why devtools provenance outline plugin', input: { on: true } },
    { label: 'Stop inspecting UI', keywords: 'inspect why devtools provenance outline plugin', input: { on: false }, onQuery: true },
  ],
} satisfies UiContribution

export const inspectEntries: ReadonlyArray<UiContribution> = [inspector, modeCommand]
