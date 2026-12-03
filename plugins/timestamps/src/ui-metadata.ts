import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * Where the time goes: beside a message's Copy (`timeline.message.meta`), at a tool row's end after its duration
 * (`timeline.tool.meta`, after the agent loop's tool timing), and on the turn rail's card (`timeline.rail.meta`). Each
 * slot hands the item `{ at }` (ms since the epoch); one island per style, so the page loads only the one configured.
 */
export const stampEntries = (style: 'absolute' | 'relative'): ReadonlyArray<UiContribution> => {
  const source = { _tag: 'Island', module: `@maocode/timestamps/ui/${style}` } as const
  return [
    { _tag: 'SlotItem', plugin: 'timestamps', slot: 'timeline.message.meta', id: 'timestamps.message', title: 'Message time', source },
    {
      _tag: 'SlotItem',
      plugin: 'timestamps',
      slot: 'timeline.tool.meta',
      id: 'timestamps.tool',
      title: 'Tool call time',
      after: ['turn-summary.tool-meta'],
      source,
    },
    { _tag: 'SlotItem', plugin: 'timestamps', slot: 'timeline.rail.meta', id: 'timestamps.turn', title: 'Turn time', source },
  ]
}
