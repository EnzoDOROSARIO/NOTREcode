import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * Where the time goes: beside a message's Copy (`timeline.message.meta`) and on the turn rail's card
 * (`timeline.rail.meta`). A tool row says only how long it took (owner round 52, DSH's one-line ToolRow): its message
 * already carries the time, and the duration's tooltip names the start. Each
 * slot hands the item `{ at }` (ms since the epoch); one island per style, so the page loads only the one configured.
 * A row with no time yet (a call still streaming: `at` is `0`) draws no stamp, and the shell skips it before loading.
 */
export const stampEntries = (style: 'absolute' | 'relative'): ReadonlyArray<UiContribution> => {
  const source = { _tag: 'Island', module: `@notrecode/timestamps/ui/${style}` } as const
  const when = [{ param: 'at', not: '0' }] as const
  return [
    { _tag: 'SlotItem', plugin: 'timestamps', slot: 'timeline.message.meta', id: 'timestamps.message', title: 'Message time', when, source },
    { _tag: 'SlotItem', plugin: 'timestamps', slot: 'timeline.rail.meta', id: 'timestamps.turn', title: 'Turn time', when, source },
  ]
}
