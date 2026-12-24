/**
 * The slots around a thread's messages: chips, marks and readings nobody came for first. Any other slot reads at once, so
 * a slot this list does not know is never late: the composer's controls, the cards and bodies in the messages, a card or a
 * popover the person opened, and the thread list's badges, which say what waits for them.
 */
const aroundMessages: ReadonlySet<string> = new Set([
  'shell.rail-foot',
  'statusbar.items',
  'thread.body',
  'thread.composer.meter',
  'thread.header.actions',
  'thread.header.lead',
  'thread.row.children',
  'timeline.tool.meta',
  'timeline.turn.footer',
])

/** What a press starts leaves within this long; a later read is the item's own again. */
const pressLasts = 1_000

const pressed = { item: '', at: Number.NEGATIVE_INFINITY }

const notePress = (event: Event) => {
  const item = event.target instanceof Element ? event.target.closest('[data-wb-slot-item]')?.getAttribute('data-wb-slot-item') : undefined
  if (item === undefined || item === null) return
  pressed.item = item
  pressed.at = event.timeStamp
}

for (const press of ['pointerdown', 'keydown']) globalThis.document?.addEventListener(press, notePress, { capture: true, passive: true })

/** When a slot item's reads leave, while a thread opens (`waiting-line.ts`). */
export const SlotReads = {
  /** Whether an item's reads wait until the opened thread's messages are shown; a composer band does when it folds. */
  wait: (item: { readonly slot: string; readonly folds?: boolean | undefined; readonly asks?: boolean | undefined }): boolean =>
    item.asks !== true && (aroundMessages.has(item.slot) || (item.slot === 'thread.composer.dock' && item.folds === true)),
  /** The person just pressed this item: what it reads now is what they asked for. */
  pressed: (item: string) => pressed.item === item && globalThis.performance.now() - pressed.at < pressLasts,
}
