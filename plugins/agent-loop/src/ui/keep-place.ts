import { Component, Mount } from '@effect/ui'
import { Effect } from 'effect'

/** A press older than this has nothing to do with the height changing now, in milliseconds. */
const pressHolds = 1000

const scrollBoxOf = (node: HTMLElement): HTMLElement | null => {
  for (let box = node.parentElement; box !== null; box = box.parentElement) {
    if (/auto|scroll/u.test(getComputedStyle(box).overflowY)) return box
  }
  return null
}

/**
 * Keeps the reader's place as a press opens or folds rows of this element. A thread scrolls from its end, so rows that
 * open would push the ones being read up and away. What stays put is the pressed row; a button at the end of a list
 * that opens more rows above itself (`data-opens-above`) keeps the element's top instead. Corrected before the paint.
 */
export const KeepPlace = Mount.make('KeepPlace', { args: {} }, (node: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      let held: { readonly row: HTMLElement; readonly top: number; readonly at: number } | null = null
      const pressed = (event: MouseEvent) => {
        const button = event.target instanceof Element ? event.target.closest<HTMLElement>('button[aria-expanded]') : null
        if (button === null || !node.contains(button)) return
        const row = button.dataset['opensAbove'] !== undefined && button.getAttribute('aria-expanded') === 'false' ? node : button
        held = { row, top: row.getBoundingClientRect().top, at: performance.now() }
      }
      const resized = new ResizeObserver(() => {
        if (held === null) return
        const { row, top, at } = held
        held = null
        if (!row.isConnected || performance.now() - at > pressHolds) return
        const moved = row.getBoundingClientRect().top - top
        if (Math.abs(moved) > 1) scrollBoxOf(node)?.scrollBy({ top: moved, behavior: 'instant' })
      })
      // On the window: Effect UI listens on its root in the capture phase and draws at once, so a listener on this node
      // would measure the row after it moved.
      const view = node.ownerDocument.defaultView
      view?.addEventListener('click', pressed, { capture: true })
      resized.observe(node)
      return () => {
        view?.removeEventListener('click', pressed, { capture: true })
        resized.disconnect()
      }
    }),
    stop => Effect.sync(stop),
  ).pipe(Effect.as(Component.noop)),
)
